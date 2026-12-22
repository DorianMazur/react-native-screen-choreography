package com.screenchoreography

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import com.facebook.react.R
import com.facebook.react.uimanager.PointerEvents
import com.facebook.react.views.view.ReactViewGroup

class ScreenChoreographyView(context: Context) : ReactViewGroup(context) {
  var onBackEligibilityChange: ((Boolean) -> Unit)? = null
  private var backEligible = false
  var onPresentationReady: ((Double, String, String) -> Unit)? = null
  var preparedAtMs = -1.0
    private set
  var attachedAtMs = -1.0
    private set
  var contentReadyAtMs = -1.0
    private set
  var presentedAtMs = -1.0
    private set

  private fun timingNow() = System.nanoTime() / 1_000_000.0

  private var active = false
  private var foregroundLayer = false
  private var inlinePresentation = false
  // The tray's shared-transition host is also inline, but only the sheet owns input.
  private val isTrayLayer get() = foregroundLayer && inlinePresentation
  private var reactActive = false
  private var prepared = false
  private var attachmentAcknowledged = false
  private var presentationRequested = false
  private var presentationAcknowledged = false
  private var attachmentDeadline = 0L
  private var presentationDeadline = 0L
  private var expectedHostNames: List<String> = emptyList()
  private var sessionId = ""
  private var presentationRequestId = 0
  private var dismissalRequestId = 0
  private var pendingPresentationAck = false
  private var pendingPresentationSessionId = ""
  private var settlementSessionId = ""
  private var settlementAcknowledged = false
  // Deactivation can precede the commit that returns retained content, so the
  // live container keeps drawing until its hosts are empty (bounded by frames).
  private var dismissing = false
  private val mainHandler = Handler(Looper.getMainLooper())
  private val contentReadiness = ViewTreeObserver.OnPreDrawListener {
    if (isTrayLayer) updateBackEligibility(canHandleBack())
    acknowledgeSettlementIfReady()
    if (settlementAcknowledged) return@OnPreDrawListener true
    // Hosts mount empty and hidden; report them in the first traversal that lays
    // them out, since the draw gate below skips dispatchDraw until content arrives.
    if (active && prepared && !attachmentAcknowledged) acknowledgeAttachmentIfReady()
    if (active && prepared) {
      // Readiness gates only startup. A renderer may intentionally fade a pair
      // out after presentation without hiding the other pairs in the host.
      val ready = presentationAcknowledged || transitionHostsAreReady(true)
      alpha = if (ready) 1f else 0f
      if (!ready && SystemClock.uptimeMillis() < attachmentDeadline) postInvalidateOnAnimation()
    }
    true
  }

  init {
    clipChildren = false
    clipToPadding = false
    isClickable = false
    // ViewGroupManager does not apply ReactViewManager's pointerEvents prop.
    // Keep this visual-only host out of RN hit testing, including its children,
    // so the destination can receive input while retained content settles.
    pointerEvents = PointerEvents.NONE
    alpha = 0f
    visibility = View.INVISIBLE
    setWillNotDraw(false)
  }

  fun setActive(value: Boolean) {
    reactActive = value
    updateActive(value || prepared)
  }

  fun setForegroundLayer(value: Boolean) {
    foregroundLayer = value
    updatePointerEvents()
    if (value) cancelPresentationReady()
  }

  fun setInlinePresentation(value: Boolean) {
    if (inlinePresentation == value) return
    inlinePresentation = value
    updatePointerEvents()
  }

  private fun updatePointerEvents() {
    val next = when {
      isTrayLayer -> PointerEvents.AUTO
      foregroundLayer -> PointerEvents.BOX_NONE
      else -> PointerEvents.NONE
    }
    if (pointerEvents == next) return
    // Gesture Handler skips groups without a background. Keep the sheet a
    // touch target even when its backdrop Pressable is disabled.
    background = if (isTrayLayer) ColorDrawable(Color.TRANSPARENT) else null
    pointerEvents = next
  }

  private fun updateActive(value: Boolean) {
    if (active == value) {
      return
    }

    active = value
    if (!value) {
      presentationRequestId += 1
      pendingPresentationAck = false
      val dismissalId = ++dismissalRequestId
      if (width <= 0 || height <= 0 || !holdsTransferredContent()) {
        finishDismissal()
        return
      }
      // A snapshot would keep painting content that has already moved, so draw
      // the live hosts until the returning commit empties them.
      dismissing = true
      alpha = 1f
      visibility = View.VISIBLE
      invalidate()
      // Queue against actual frame boundaries. Handler.post can run twice
      // before the next draw and release the bridge frame too early.
      postOnAnimation {
        postOnAnimation release@{
          if (active || dismissalId != dismissalRequestId) return@release
          finishDismissal()
        }
      }
      return
    }

    dismissalRequestId += 1
    dismissing = false
    alpha = 1f
    visibility = View.VISIBLE
    invalidate()
    acknowledgeAttachmentIfReady()
    schedulePresentationReady()
  }

  fun setSessionId(value: String) {
    if (sessionId == value) {
      return
    }

    cancelPresentationReady()
    sessionId = value
    // Props can arrive in either order when React batches activation and
    // settlement. Keep the requested ID; the pre-draw check matches both IDs.
    settlementAcknowledged = false
    preparedAtMs = -1.0
    attachedAtMs = -1.0
    contentReadyAtMs = -1.0
    presentedAtMs = -1.0
    prepared = false
    attachmentAcknowledged = false
    presentationRequested = false
    presentationAcknowledged = false
    presentationDeadline = 0L
    updateActive(reactActive)
    if (active) {
      schedulePresentationReady()
    }
  }

  fun prepare(expectedSessionId: String) {
    if (expectedSessionId.isEmpty() || expectedSessionId != sessionId) return
    if (settlementSessionId == sessionId) {
      // A UI handler installed after the pre-draw acknowledgment can replay it.
      // Never infer settlement from a command issued during a Fabric transaction.
      if (settlementAcknowledged) {
        onPresentationReady?.invoke(SystemClock.uptimeMillis().toDouble(), sessionId, "settled")
      } else {
        invalidate()
      }
      return
    }
    val replayPresentation = presentationAcknowledged
    val replayAttachment = attachmentAcknowledged
    if (!prepared) {
      // A build flag is available before any React props or UI commands arrive.
      if (BuildConfig.TRACE_PRESENTATION) preparedAtMs = timingNow()
      prepared = true
      attachmentDeadline = SystemClock.uptimeMillis() + 1000L
    }
    updateActive(true)
    acknowledgeAttachmentIfReady()
    if (replayPresentation && active && isAttachedToWindow && windowToken != null &&
      transitionHostsAreReady(true)) {
      onPresentationReady?.invoke(SystemClock.uptimeMillis().toDouble(), sessionId, "presented")
    } else if (replayAttachment && active && isAttachedToWindow && windowToken != null &&
      SystemClock.uptimeMillis() < attachmentDeadline && transitionHostsAreReady(false)) {
      onPresentationReady?.invoke(SystemClock.uptimeMillis().toDouble(), sessionId, "attached")
    }
    if (!attachmentAcknowledged && SystemClock.uptimeMillis() < attachmentDeadline) postInvalidateOnAnimation()
  }

  fun prepareFromReact() {
    // Only explicit UI retries may replay readiness, not animated prop updates.
    if (reactActive && !foregroundLayer && !prepared && expectedHostNames.isNotEmpty()) prepare(sessionId)
  }

  fun setPresentationRequested(value: Boolean) {
    // React may reapply false animated props; latch until the session changes.
    if (!value || sessionId.isEmpty() || presentationRequested) return
    presentationRequested = true
    presentationDeadline = SystemClock.uptimeMillis() + 1000L
    schedulePresentationReady()
  }

  fun setExpectedHostNames(names: List<String>) {
    expectedHostNames = names
    if (prepared && presentationRequested) schedulePresentationReady()
  }

  fun setSettlementSessionId(value: String) {
    if (settlementSessionId == value) return
    settlementSessionId = value
    settlementAcknowledged = false
    if (value.isNotEmpty() && value == sessionId) cancelPresentationReady()
    invalidate()
  }

  private fun acknowledgeSettlementIfReady() {
    if (settlementAcknowledged || settlementSessionId.isEmpty() ||
      settlementSessionId != sessionId || !isAttachedToWindow) return
    // Inspect after Fabric has applied the entire retargeting transaction.
    if (holdsTransferredContent()) {
      postInvalidateOnAnimation()
      return
    }
    settlementAcknowledged = true
    // Renderer decorations must not cover content that now draws at its endpoint.
    alpha = 0f
    onPresentationReady?.invoke(SystemClock.uptimeMillis().toDouble(), settlementSessionId, "settled")
  }

  private fun acknowledgeAttachmentIfReady() {
    if (!prepared || attachmentAcknowledged || !active || !isAttachedToWindow || windowToken == null ||
      SystemClock.uptimeMillis() >= attachmentDeadline || !transitionHostsAreReady(false)) return
    attachmentAcknowledged = true
    if (BuildConfig.TRACE_PRESENTATION && attachedAtMs < 0) attachedAtMs = timingNow()
    onPresentationReady?.invoke(SystemClock.uptimeMillis().toDouble(), sessionId, "attached")
    setPresentationRequested(true)
  }

  fun cancelPresentationReady() {
    // A recycled view must reject acknowledgments queued for its previous owner.
    presentationRequestId += 1
    pendingPresentationAck = false
    pendingPresentationSessionId = ""
    mainHandler.removeCallbacksAndMessages(null)
  }

  override fun dispatchDraw(canvas: Canvas) {
    if (settlementAcknowledged) return
    if (dismissing) {
      // Content returned in this traversal draws at its destination instead.
      if (!holdsTransferredContent()) {
        val dismissalId = dismissalRequestId
        post { if (!active && dismissalId == dismissalRequestId) finishDismissal() }
        return
      }
      super.dispatchDraw(canvas)
      postInvalidateOnAnimation()
      return
    }
    if (prepared && !attachmentAcknowledged) {
      acknowledgeAttachmentIfReady()
      if (!attachmentAcknowledged && SystemClock.uptimeMillis() < attachmentDeadline) postInvalidateOnAnimation()
    }
    // Gate the first draw on every host's content so partial transfers never paint.
    if (prepared && active && !presentationAcknowledged && !transitionHostsAreReady(true)) {
      if (SystemClock.uptimeMillis() < attachmentDeadline) postInvalidateOnAnimation()
      return
    }
    super.dispatchDraw(canvas)

    if (pendingPresentationAck && active) {
      if (SystemClock.uptimeMillis() >= presentationDeadline) {
        pendingPresentationAck = false
        return
      }
      if (!transitionHostsAreReady(true)) {
        if (SystemClock.uptimeMillis() < presentationDeadline) postInvalidateOnAnimation()
        else pendingPresentationAck = false
        return
      }
      pendingPresentationAck = false
      val requestId = presentationRequestId
      val presentedSessionId = pendingPresentationSessionId
      // Run after this draw traversal, but bypass the synchronization barrier
      // installed by invalidate() for the next frame. A normal Handler.post
      // unnecessarily waits for that next traversal before acknowledging this one.
      val acknowledgement = Message.obtain(mainHandler, Runnable {
        if (active && requestId == presentationRequestId && presentedSessionId == sessionId && windowToken != null) {
          if (!transitionHostsAreReady(true)) {
            if (SystemClock.uptimeMillis() < presentationDeadline) {
              pendingPresentationAck = true
              postInvalidateOnAnimation()
            }
            return@Runnable
          }
          presentationAcknowledged = true
          if (BuildConfig.TRACE_PRESENTATION && presentedAtMs < 0) presentedAtMs = timingNow()
          onPresentationReady?.invoke(SystemClock.uptimeMillis().toDouble(), presentedSessionId, "presented")
        }
      })
      acknowledgement.isAsynchronous = true
      acknowledgement.sendToTarget()
    }
  }

  private fun finishDismissal() {
    dismissing = false
    alpha = 0f
    visibility = View.INVISIBLE
    invalidate()
  }

  private fun holdsTransferredContent(): Boolean {
    fun visit(view: View): Boolean {
      val name = view.getTag(R.id.view_tag_native_id) as? String
      if (name != null && name.endsWith(":content")) return true
      if (view is ViewGroup) {
        for (index in 0 until view.childCount) if (visit(view.getChildAt(index))) return true
      }
      return false
    }
    for (index in 0 until childCount) if (visit(getChildAt(index))) return true
    return false
  }

  // Native stacks detach covered screens or block descendant focus when the
  // next screen is translucent. An undimmed sheet does neither, so also look for
  // a screen above. None of these cases unmounts the React Back handler.
  private fun canHandleBack(): Boolean {
    var ancestor: View? = this
    while (ancestor != null) {
      if (ancestor.visibility != View.VISIBLE ||
        (ancestor is ViewGroup && ancestor.descendantFocusability == ViewGroup.FOCUS_BLOCK_DESCENDANTS) ||
        isBelowAnotherScreen(ancestor)
      ) return false
      ancestor = ancestor.parent as? View
    }
    return isAttachedToWindow
  }

  // Native screens are fragments, ordered from back to front in their container.
  // Ordinary siblings, such as a tab bar, are not and must not count as covering.
  private fun isBelowAnotherScreen(view: View): Boolean {
    if (!isFragmentRoot(view)) return false
    val container = view.parent as? ViewGroup ?: return false
    for (index in container.indexOfChild(view) + 1 until container.childCount) {
      val sibling = container.getChildAt(index)
      if (sibling.visibility == View.VISIBLE && isFragmentRoot(sibling)) return true
    }
    return false
  }

  private fun isFragmentRoot(view: View) =
    view.getTag(androidx.fragment.R.id.fragment_container_view_tag) != null

  private fun updateBackEligibility(eligible: Boolean) {
    if (backEligible == eligible) return
    backEligible = eligible
    onBackEligibilityChange?.invoke(eligible)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    viewTreeObserver.addOnPreDrawListener(contentReadiness)
    if (active) {
      acknowledgeAttachmentIfReady()
      schedulePresentationReady()
    }
  }

  override fun onDetachedFromWindow() {
    updateBackEligibility(false)
    if (viewTreeObserver.isAlive) viewTreeObserver.removeOnPreDrawListener(contentReadiness)
    super.onDetachedFromWindow()
    cancelPresentationReady()
    attachmentAcknowledged = false
    dismissalRequestId += 1
    dismissing = false
  }

  private fun schedulePresentationReady() {
    if (!prepared || foregroundLayer || !active || windowToken == null || presentationAcknowledged ||
      !presentationRequested || SystemClock.uptimeMillis() >= presentationDeadline) {
      return
    }

    presentationRequestId += 1
    pendingPresentationSessionId = sessionId
    pendingPresentationAck = true
    invalidate()
  }

  private fun transitionHostsAreReady(requireContent: Boolean): Boolean {
    if (expectedHostNames.isEmpty()) return false
    val remaining = expectedHostNames.toMutableSet()
    fun visit(view: View) {
      val name = view.getTag(R.id.view_tag_native_id) as? String
      val host = view.parent as? ViewGroup
      // The marker is a child of the public PortalHost, never transferred content.
      // Renderer alpha is app motion, not readiness: backward sessions start where
      // renderers may be fully faded, and our own alpha is the reveal gate.
      if (name != null && remaining.contains(name) && host != null && host.isAttachedToWindow &&
        host.windowToken == windowToken && host.width > 0 && host.height > 0 &&
        (!requireContent || hostContainsContent(host, name))) {
        remaining.remove(name)
      }
      if (remaining.isNotEmpty() && view is ViewGroup) {
        for (index in 0 until view.childCount) visit(view.getChildAt(index))
      }
    }
    visit(this)
    if (remaining.isEmpty() && requireContent && BuildConfig.TRACE_PRESENTATION && contentReadyAtMs < 0) {
      contentReadyAtMs = timingNow()
    }
    return remaining.isEmpty()
  }

  private fun hostContainsContent(host: ViewGroup, hostName: String): Boolean {
    // Retained content may have no native views of its own; its portal always
    // carries a marker named after the receiving host.
    val contentId = "$hostName:content"
    for (index in 0 until host.childCount) {
      if (host.getChildAt(index).getTag(R.id.view_tag_native_id) == contentId) return true
    }
    return false
  }
}
