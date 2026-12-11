package screenchoreography.example.macrobenchmark

import android.app.KeyguardManager
import android.content.ComponentName
import android.content.Intent
import android.graphics.Rect
import android.os.Bundle
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Direction
import androidx.test.uiautomator.StaleObjectException
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import java.io.ByteArrayOutputStream
import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

/** Release-like fixture measurements; no timing claim is derived from automation wall time. */
@RunWith(Parameterized::class)
class ChoreographyBenchmarks(private val scenario: String) {
  private val instrumentation = InstrumentationRegistry.getInstrumentation()
  private val arguments = InstrumentationRegistry.getArguments()
  private val device = UiDevice.getInstance(instrumentation)
  private val interactions = JSONArray()
  private var scrollEnds = 0
  @Test
  fun repeatedNavigationTimingAndInput() {
    val screenCycles = arguments.getString("performanceScreenTimingCycles", "20").toInt().also {
      require(it in 1..99) { "performanceScreenTimingCycles must be between 1 and 99" }
    }
    val trayCycles = arguments.getString("performanceTrayTimingCycles", "5").toInt().also {
      require(it in 1..5) { "performanceTrayTimingCycles must be between 1 and 5" }
    }
    val cycles = if (scenario.startsWith("tray-")) trayCycles else screenCycles
    device.wakeUp()
    device.executeShellCommand("wm dismiss-keyguard")
    check(!instrumentation.context.getSystemService(KeyguardManager::class.java).isDeviceLocked) {
      "Unlock the test device before running performance measurements"
    }
    try {
      // Slow local cold boots can opt in without relaxing CI or input checks.
      val startupTimeout = arguments.getString("performanceStartupTimeoutMs", "$TIMEOUT_MS").toLong()
      require(startupTimeout > 0) { "performanceStartupTimeoutMs must be positive" }
      val deadline = SystemClock.uptimeMillis() + startupTimeout
      recoverLauncherAnr(deadline)
      device.executeShellCommand("am force-stop $APP_ID")
      instrumentation.context.startActivity(launchIntent())
      awaitStartup(deadline)
      repeat(cycles) { cycle ->
        if (scenario.startsWith("tray-")) trayCycle(cycle) else roundTrip()
      }
    } catch (failure: Throwable) {
      // Preserve the collector's rejection reason and the actual UI before
      // AGP uninstalls the app. Diagnostic failures must not mask the assertion.
      try {
        writeArtifact("$scenario-failure-input.json", JSONObject().apply {
          put("error", failure.toString())
          put("interactions", interactions)
        }.toString(2))
        val hierarchy = ByteArrayOutputStream()
        device.dumpWindowHierarchy(hierarchy)
        writeArtifact("$scenario-failure-window.xml", hierarchy.toString("UTF-8"))
        // Export diagnostics through accessibility if the failure is hit
        // testing itself. The measured probes always use real device touches.
        exportRun(diagnostic = true)
      } catch (diagnosticFailure: Throwable) {
        failure.addSuppressed(diagnosticFailure)
      }
      throw failure
    }
    exportRun()
  }

  private fun roundTrip() {
    val (open, back) = when (scenario) {
      "gallery" -> "View Aurora" to "Back to gallery"
      "trips" -> "Open SEILAND NORWAY trip" to "Back to trips"
      "wallet" -> "Open Polygon" to "Back to wallet"
      else -> error("Unknown performance scenario: $scenario")
    }
    click(open, leadingQuarter = true)
    await("benchmark-detail-settled")
    click("benchmark-detail-probe")
    await("benchmark-detail-probe-ack")
    click(back)
    await("benchmark-list-settled")
    click("benchmark-list-probe")
    await("benchmark-list-probe-ack")
  }

  private fun trayCycle(cycle: Int) {
    val controls = when (scenario) {
      "tray-wallet" -> listOf("Wallet dynamic tray", "Send money", "Choose recipient", "Alex Morgan", "Back in tray", "Back in tray", "Back in tray", "Close tray")
      "tray-gallery" -> listOf("Gallery dynamic tray", "Explore Plus", "Good to know", "Back in tray", "Back in tray", "Close tray")
      else -> error("Unknown tray scenario: $scenario")
    }
    controls.forEachIndexed { index, control ->
      val step = cycle * controls.size + index + 1
      // This link follows the plans and can be below the viewport on small phones.
      if (scenario == "tray-gallery" && index == 2) scrollTo(control)
      click(control)
      await("benchmark-tray-step-$step-settled")
      click("benchmark-tray-probe")
      await("benchmark-tray-step-$step-probe-ack")
      if (scenario == "tray-wallet" && index == 1) {
        click("Amount")
        await("4")
        // Focus-time selection can arrive after the keyboard. Clear explicitly
        // before tapping a real key so the edit is independent of caret position.
        device.findObject(By.desc("Amount")).text = ""
        assertTrue("Draft clear failed", device.wait(Until.hasObject(By.desc("Amount").text("")), TIMEOUT_MS))
        click("4")
        assertTrue("Draft edit failed", device.wait(Until.hasObject(By.desc("Amount").text("4")), TIMEOUT_MS))
      }
      if (scenario == "tray-wallet" && index == 5) {
        assertTrue("Back lost the retained draft", device.hasObject(By.desc("Amount").text("4")))
      }
    }
  }

  private fun exportRun(diagnostic: Boolean = false) {
    val previousFiles = fixtureFiles()
    if (diagnostic) {
      fun activate(node: AccessibilityNodeInfo): Boolean {
        if (node.contentDescription?.toString() == "benchmark-end") {
          return node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        }
        for (index in 0 until node.childCount) {
          val child = node.getChild(index) ?: continue
          if (activate(child)) return true
        }
        return false
      }
      check(instrumentation.uiAutomation.rootInActiveWindow?.let(::activate) == true) {
        "Cannot activate diagnostic export"
      }
    } else {
      click("benchmark-end")
    }
    await("benchmark-export-complete")
    // A failed fixture may already display its first export marker. Wait for
    // this export's file as well, so diagnostic re-exports cannot lose evidence.
    val exportDeadline = SystemClock.uptimeMillis() + TIMEOUT_MS
    var exportedFiles = fixtureFiles() - previousFiles
    while (exportedFiles.isEmpty() && SystemClock.uptimeMillis() < exportDeadline) {
      SystemClock.sleep(50)
      exportedFiles = fixtureFiles() - previousFiles
    }
    check(exportedFiles.size == 1) { "Expected one new fixture export, found $exportedFiles" }
    val filename = exportedFiles.single()
    // executeShellCommand tokenizes arguments; it does not parse shell quotes.
    // The directory is constant and fixtureFiles accepts only safe filenames.
    val contents = device.executeShellCommand("cat $APP_OUTPUT_DIRECTORY/$filename")
    check(JSONObject(contents).getString("scenario") == scenario) { "Fixture export scenario mismatch" }
    // AGP can uninstall both packages at the end of connected tests, deleting
    // their external files. Preserve the report before that cleanup happens.
    writeArtifact("fixture-$filename", contents)
  }

  private fun fixtureFiles(): Set<String> =
    device.executeShellCommand("ls $APP_OUTPUT_DIRECTORY")
      .lineSequence().map { it.trim() }
      .filter { it.matches(Regex("[A-Za-z0-9_.-]+\\.json")) }.toSet()

  private fun launchIntent() = Intent(Intent.ACTION_MAIN).apply {
    component = ComponentName(APP_ID, "$APP_ID.MainActivity")
    addCategory(Intent.CATEGORY_LAUNCHER)
    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
    putExtra("performanceScenario", scenario)
  }

  private fun recoverLauncherAnr(deadline: Long) {
    val root = instrumentation.uiAutomation.rootInActiveWindow ?: return
    val titles = root.findAccessibilityNodeInfosByViewId("android:id/alertTitle")
    if (titles.isEmpty()) return
    val titleNode = titles.singleOrNull() ?: error("Ambiguous startup dialog in ${root.packageName}")
    val title = titleNode.text?.toString()
    check(root.packageName == "android" && titleNode.packageName == "android" &&
      titleNode.windowId == root.windowId && title == "Pixel Launcher isn't responding") {
      "Unexpected startup dialog in ${root.packageName}: $title"
    }
    val recovery = JSONObject().put("dialog", title).put("uptimeMs", SystemClock.uptimeMillis())
    interactions.put(recovery)
    // Both nodes must belong to this framework window. A coordinate click could
    // land on the example if the system removes the dialog between reads.
    val close = root.findAccessibilityNodeInfosByViewId("android:id/aerr_close").singleOrNull()
    check(close != null && close.packageName == "android" && close.windowId == root.windowId) {
      "Pixel Launcher ANR has no framework Close app action"
    }
    recovery.put("action", "aerr_close")
    check(close.performAction(AccessibilityNodeInfo.ACTION_CLICK)) { "Could not dismiss $title" }
    while (SystemClock.uptimeMillis() < deadline) {
      val active = instrumentation.uiAutomation.rootInActiveWindow
      if (active == null || active.windowId != root.windowId ||
        active.findAccessibilityNodeInfosByViewId("android:id/alertTitle").none { it.text?.toString() == title }
      ) return
      SystemClock.sleep(50)
    }
    error("Pixel Launcher ANR persisted after Close app")
  }

  private fun awaitStartup(deadline: Long) {
    interactions.put(JSONObject().put("waitFor", "benchmark-ready").put("uptimeMs", SystemClock.uptimeMillis()))
    while (SystemClock.uptimeMillis() < deadline) {
      recoverLauncherAnr(deadline)
      val root = instrumentation.uiAutomation.rootInActiveWindow
      if (root?.packageName == APP_ID &&
        root.findAccessibilityNodeInfosByText("benchmark-ready").any {
          it.windowId == root.windowId && it.packageName == APP_ID &&
            it.contentDescription?.toString() == "benchmark-ready" && it.isVisibleToUser
        }
      ) return
      SystemClock.sleep(50)
    }
    val root = instrumentation.uiAutomation.rootInActiveWindow
    check(root?.packageName == APP_ID) { "Benchmark startup blocked by window: ${root?.packageName}" }
    error("Missing fixture marker: benchmark-ready")
  }

  private fun await(label: String, timeoutMs: Long = TIMEOUT_MS) {
    interactions.put(JSONObject().put("waitFor", label).put("uptimeMs", SystemClock.uptimeMillis()))
    assertTrue("Missing fixture marker: $label", device.wait(Until.hasObject(By.desc(label)), timeoutMs))
  }

  private fun scrollTo(label: String) {
    repeat(5) {
      val target = device.findObject(By.desc(label))
      if (target != null && !touchBounds(target).isEmpty) return
      val scroll = checkNotNull(device.findObject(By.scrollable(true))) {
        "No scroll container for fixture control: $label"
      }
      interactions.put(JSONObject().put("scrollTo", label).put("bounds", scroll.visibleBounds.toShortString())
        .put("uptimeMs", SystemClock.uptimeMillis()))
      scroll.setGestureMargin(scroll.visibleBounds.height() / 5)
      scroll.scroll(Direction.DOWN, 0.6f)
      // Accessibility can become idle while the native ScrollView still
      // intercepts taps to stop its fling. Wait for RN's momentum-end event.
      await("benchmark-tray-scroll-${++scrollEnds}-settled")
    }
    val target = device.findObject(By.desc(label))
    check(target != null && !touchBounds(target).isEmpty) { "Fixture control not visible after scrolling: $label" }
  }

  private fun touchBounds(target: UiObject2): Rect {
    val bounds = Rect(target.visibleBounds)
    var ancestor = target.parent
    while (ancestor != null) {
      // UiAutomator 2.3 leaves visibleBounds unchanged when Rect.intersect
      // finds no overlap. Offscreen scroll children can therefore look visible.
      if (ancestor.isScrollable && !bounds.intersect(ancestor.visibleBounds)) return Rect()
      ancestor = ancestor.parent
    }
    return bounds
  }

  private fun click(label: String, leadingQuarter: Boolean = false) {
    val deadline = SystemClock.uptimeMillis() + TIMEOUT_MS
    var bounds: Rect? = null
    while (bounds == null && SystemClock.uptimeMillis() < deadline) {
      try {
        val target = device.findObject(By.desc(label))
        if (target != null && target.isEnabled) {
          val candidate = touchBounds(target)
          if (!candidate.isEmpty) bounds = candidate
        }
      } catch (_: StaleObjectException) {
        // Retry only the read: React can replace accessibility nodes between
        // lookup and bounds retrieval. A tap is never replayed after injection.
      }
      if (bounds == null) SystemClock.sleep(20)
    }
    val targetBounds = checkNotNull(bounds) { "Missing fixture control: $label" }
    // Wide example cards can extend behind the benchmark toolbar on the right.
    val x = if (leadingQuarter) targetBounds.left + targetBounds.width() / 4 else targetBounds.centerX()
    interactions.put(JSONObject().put("tap", label).put("bounds", targetBounds.toShortString())
      .put("x", x).put("y", targetBounds.centerY()).put("uptimeMs", SystemClock.uptimeMillis()))
    // UiAutomator injects an actual device touch; this never invokes JS onPress directly.
    check(device.click(x, targetBounds.centerY())) { "Touch injection failed: $label" }
  }

  private fun writeArtifact(filename: String, contents: String) {
    require(filename.matches(Regex("[A-Za-z0-9_.-]+"))) { "Invalid artifact filename" }
    // AGP supplies an additional-output directory inside this test package's
    // external media directory. Both instrumentation and adb can access it.
    @Suppress("DEPRECATION")
    val mediaRoot = checkNotNull(instrumentation.targetContext.externalMediaDirs.firstOrNull()) {
      "Instrumentation external media directory is unavailable"
    }
    val outputRoot = arguments.getString("additionalTestOutputDir")?.let(::File) ?: mediaRoot
    // A subdirectory also protects these files from AndroidX's initialization,
    // which clears regular files at the root of its output directories.
    val outputDirectory = File(outputRoot, "performance").apply {
      check(isDirectory || mkdirs()) { "Cannot create benchmark artifact directory: $absolutePath" }
    }
    val destination = File(outputDirectory, filename)
    val bytes = contents.toByteArray(Charsets.UTF_8)
    destination.writeBytes(bytes)
    check(destination.length() == bytes.size.toLong()) {
      "Incomplete benchmark artifact: ${destination.absolutePath}, expected ${bytes.size}, wrote ${destination.length()} bytes"
    }
    // Standard instrumentation additional-output contract, also used by
    // AndroidX Benchmark. Avoid depending on its restricted internal Outputs API.
    instrumentation.sendStatus(2, Bundle().apply {
      putString("additionalTestOutputFile_$filename", destination.absolutePath)
    })
  }

  companion object {
    private const val APP_ID = "screenchoreography.example"
    private const val APP_OUTPUT_DIRECTORY = "/sdcard/Android/data/$APP_ID/files/performance"
    private const val TIMEOUT_MS = 15000L

    @JvmStatic
    @Parameterized.Parameters(name = "{0}")
    fun scenarios(): List<Array<String>> = listOf("tray-gallery", "tray-wallet", "gallery", "trips", "wallet").map { arrayOf(it) }
  }
}
