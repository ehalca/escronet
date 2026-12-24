package com.escronet

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * JS access to the Whisper speed benchmark ([DevicePerformance]).
 *
 *   getDevicePerformance() → stored result or null
 *   runBenchmark(force)    → result; uses the stored one when fresh unless force.
 *                            Rejects with CALL_ACTIVE / POWER_SAVE / BUSY (try again on a
 *                            later launch) or FAILED.
 */
class DevicePerformanceModule(context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context) {

    private val executor: ExecutorService = Executors.newSingleThreadExecutor { r ->
        Thread(r, "escronet-benchmark").apply { isDaemon = true }
    }

    override fun getName(): String = "DevicePerformance"

    @ReactMethod
    fun getDevicePerformance(promise: Promise) {
        promise.resolve(DevicePerformance.stored(reactApplicationContext)?.let { toMap(it, cached = true) })
    }

    @ReactMethod
    fun runBenchmark(force: Boolean, promise: Promise) {
        executor.execute {
            try {
                when (val outcome = DevicePerformance.run(reactApplicationContext, force)) {
                    is DevicePerformance.Outcome.Measured -> promise.resolve(toMap(outcome.result, cached = false))
                    is DevicePerformance.Outcome.Cached -> promise.resolve(toMap(outcome.result, cached = true))
                    is DevicePerformance.Outcome.Skipped -> promise.reject(outcome.reason, "Benchmark skipped: ${outcome.reason}")
                    is DevicePerformance.Outcome.Failed -> promise.reject("FAILED", outcome.reason)
                }
            } catch (e: Exception) {
                promise.reject("FAILED", e.message, e)
            }
        }
    }

    override fun invalidate() {
        executor.shutdownNow()
        super.invalidate()
    }

    private fun toMap(r: DevicePerformance.Result, cached: Boolean): WritableMap =
        Arguments.createMap().apply {
            putString("tier", r.tier)
            putDouble("rtf", r.rtf)
            putString("modelId", r.modelId)
            putString("measuredAt", r.measuredAtIso)
            putBoolean("fresh", DevicePerformance.isFresh(r))
            putBoolean("cached", cached)
        }
}
