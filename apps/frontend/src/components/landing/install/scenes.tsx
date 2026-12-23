"use client";

import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { useTranslation } from "react-i18next";
import { ShieldIcon } from "../ShieldIcon";
import { PhoneIcon } from "../scroll-story/ScrollStory";

/**
 * The phone screens of the setup story (ScrollStory), one per step. Labels that also
 * exist in the app (QR modal, consent titles, protection status) use the app's own strings.
 */

const k = (key: string) => `landing.install.scene.${key}`;

function useTicker(stepMs: number) {
  const [n, setN] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setN((v) => v + 1), stepMs);
    return () => clearInterval(id);
  }, [stepMs]);
  return n;
}

/** Milliseconds since mount, refreshed every 200 ms (wall clock, so it doesn't drift under load). */
function useElapsed() {
  const [ms, setMs] = useState(0);
  useEffect(() => {
    const start = performance.now();
    const id = setInterval(() => setMs(performance.now() - start), 200);
    return () => clearInterval(id);
  }, []);
  return ms;
}

function Toggle({ on }: { on: boolean }) {
  return (
    <span className={`relative inline-block w-8 h-4.5 rounded-full transition-colors duration-500 ${on ? "bg-emerald-500" : "bg-navy-600"}`}>
      <span className={`absolute top-0.5 w-3.5 h-3.5 rounded-full bg-white transition-all duration-500 ${on ? "left-4" : "left-0.5"}`} />
    </span>
  );
}

function AppIcon({ size = 48 }: { size?: number }) {
  return (
    <div className="rounded-2xl bg-navy-900 border border-navy-600 flex items-center justify-center" style={{ width: size, height: size }}>
      <ShieldIcon size={size * 0.55} />
    </div>
  );
}

// 1 ─ Download ───────────────────────────────────────────────────────────────
function Download() {
  const { t } = useTranslation();
  const tick = useTicker(1000);
  const phase = tick < 1 ? "idle" : tick < 4 ? "installing" : "done";
  return (
    <div className="h-full flex flex-col px-4">
      <div className="mt-6 flex items-center gap-3">
        <AppIcon size={56} />
        <div>
          <p className="text-white font-bold text-sm">Escronet</p>
          <p className="text-[10px] text-muted">{t("landing.hero.ctaAndroidBeta")}</p>
          <p className="text-[10px] text-sky-300 mt-0.5">★★★★★</p>
        </div>
      </div>

      <div className="mt-6">
        {phase === "installing" ? (
          <div className="h-9 rounded-full bg-navy-700 overflow-hidden">
            <motion.div className="h-full bg-sky-400" initial={{ width: "5%" }} animate={{ width: "100%" }} transition={{ duration: 3, ease: "easeInOut" }} />
          </div>
        ) : (
          <motion.div
            key={phase}
            initial={{ scale: 0.95, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            className="h-9 rounded-full bg-sky-400 text-navy-900 text-xs font-bold flex items-center justify-center"
          >
            {phase === "done" ? t(k("open")) : t(k("install"))}
          </motion.div>
        )}
        <p className="mt-2 text-center text-[10px] text-muted">{phase === "installing" ? t(k("installing")) : " "}</p>
      </div>

      <div className="mt-auto mb-10 flex flex-col gap-2">
        {(["noEmail", "noPassword", "deviceIdentity"] as const).map((key, i) => (
          <motion.div
            key={key}
            initial={{ opacity: 0, x: -8 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: 0.6 + i * 0.25 }}
            className="flex items-center gap-2 rounded-xl bg-navy-900/70 border border-navy-700 px-3 py-2 text-[10.5px] text-gray-200"
          >
            <span className="text-emerald-400">✓</span>
            {t(k(key))}
          </motion.div>
        ))}
      </div>
    </div>
  );
}

// 2 ─ Permissions ────────────────────────────────────────────────────────────
const PERMS = [
  { key: "permPhone", icon: "📞" },
  { key: "permContacts", icon: "👥" },
  { key: "permMic", icon: "🎙️" },
  { key: "permSms", icon: "💬" },
  { key: "permNotifications", icon: "🔔" },
] as const;

function Permissions() {
  const { t } = useTranslation();
  const tick = useTicker(1300);
  const current = Math.min(tick, PERMS.length); // PERMS.length = all granted
  return (
    <div className="h-full flex flex-col px-3 relative">
      <ul className="mt-6 flex flex-col gap-1.5 px-1">
        {PERMS.map((p, i) => (
          <li key={p.key} className="flex items-center justify-between rounded-xl bg-navy-900/70 border border-navy-700 px-3 py-2 text-[10.5px]">
            <span className="flex items-center gap-2 text-gray-200">
              <span>{p.icon}</span>
              {t(k(`${p.key}Name`))}
            </span>
            <span className={`transition-colors duration-300 ${i < current ? "text-emerald-400" : "text-navy-600"}`}>{i < current ? "✓" : "○"}</span>
          </li>
        ))}
      </ul>

      {current < PERMS.length && (
        <motion.div
          key={current}
          initial={{ y: 40, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          transition={{ type: "spring", stiffness: 260, damping: 24 }}
          className="absolute left-3 right-3 bottom-10 rounded-2xl bg-[#1f2a37] border border-navy-600 p-4 shadow-2xl"
        >
          <div className="text-center text-xl">{PERMS[current].icon}</div>
          <p className="mt-2 text-center text-[11.5px] text-white leading-snug">{t(k(`${PERMS[current].key}Ask`))}</p>
          <div className="mt-3 flex flex-col gap-1 text-[11px] font-semibold text-center">
            <motion.span
              className="rounded-lg py-1.5 text-sky-300"
              animate={{ backgroundColor: ["rgba(79,195,247,0)", "rgba(79,195,247,0.25)", "rgba(79,195,247,0)"] }}
              transition={{ delay: 0.7, duration: 0.5 }}
            >
              {t(k("allow"))}
            </motion.span>
            <span className="py-1.5 text-muted">{t(k("deny"))}</span>
          </div>
        </motion.div>
      )}
      {current >= PERMS.length && (
        <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="mt-auto mb-10 text-center text-[11px] text-emerald-300">
          ✓ {t(k("allGranted"))}
        </motion.p>
      )}
    </div>
  );
}

// 3 ─ Display over other apps ────────────────────────────────────────────────
function Overlay() {
  const { t } = useTranslation();
  const on = useTicker(1200) >= 1;
  return (
    <div className="h-full flex flex-col px-4">
      <p className="mt-6 text-[10px] text-muted">← {t(k("settings"))}</p>
      <p className="mt-2 text-white font-bold text-[15px] leading-tight">{t(k("overlayTitle"))}</p>
      <div className="mt-5 flex items-center gap-3 rounded-xl bg-navy-900/70 border border-navy-700 p-3">
        <AppIcon size={32} />
        <div className="flex-1">
          <p className="text-[11.5px] text-white font-semibold">Escronet</p>
          <p className="text-[10px] text-muted">{t(k("overlayRow"))}</p>
        </div>
        <Toggle on={on} />
      </div>
      <p className="mt-3 text-[10px] text-muted leading-snug px-1">{t(k("overlayHint"))}</p>

      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: on ? 1 : 0, y: on ? 0 : 12 }}
        transition={{ delay: 0.5 }}
        className="mt-auto mb-10 rounded-xl border border-navy-700 bg-navy-900/60 p-2.5"
      >
        <div className="rounded-lg bg-red-600 px-2 py-1.5 text-[9.5px] font-bold text-white text-center">⚠️ {t("landing.howItWorks.scene.warningTitle")}</div>
        <div className="mt-1.5 h-14 rounded-lg bg-navy-800 flex items-center justify-center text-[10px] text-muted">{t(k("callScreen"))}</div>
      </motion.div>
    </div>
  );
}

// 4 ─ Guardian pairing ───────────────────────────────────────────────────────
// Deterministic QR-like pattern (decorative).
const QR = Array.from({ length: 121 }, (_, i) => ((i * 37 + (i % 11) * 7) % 5 < 2 ? 1 : 0));
const FINDER = (r: number, c: number) => (r < 3 && c < 3) || (r < 3 && c > 7) || (r > 7 && c < 3);
/** The scanner phone (GuardianScanner) reads the code at SCAN_DONE_MS; the main scene links just after. */
const SCAN_DONE_MS = 3000;

function QrGrid({ cell, gap = "gap-[2px]" }: { cell: string; gap?: string }) {
  return (
    <div className={`grid grid-cols-11 ${gap}`} aria-hidden>
      {QR.map((v, i) => {
        const r = Math.floor(i / 11), c = i % 11;
        return <span key={i} className={`${cell} ${FINDER(r, c) || v ? "bg-navy-900" : "bg-white"}`} />;
      })}
    </div>
  );
}

function Guardian() {
  const { t } = useTranslation();
  const linked = useElapsed() >= SCAN_DONE_MS + 600;
  return (
    <div className="h-full flex flex-col items-center px-4">
      <p className="mt-6 text-white font-bold text-sm">{t("guardian.qrModalTitle")}</p>
      <div className="relative mt-4 p-3 rounded-xl bg-white">
        <QrGrid cell="w-[9px] h-[9px]" />
      </div>
      <p className="mt-2 text-[10px] text-muted">{t("guardian.qrExpires")}</p>

      <div className="mt-auto mb-10 w-full">
        {linked ? (
          <motion.div
            initial={{ scale: 0.9, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            className="flex items-center gap-3 rounded-xl bg-emerald-500/15 border border-emerald-400/50 p-3"
          >
            <div className="w-9 h-9 rounded-full bg-emerald-500/30 flex items-center justify-center text-sm">👨</div>
            <div>
              <p className="text-[11.5px] font-semibold text-emerald-200">{t(k("guardianLinked"))}</p>
              <p className="text-[10px] text-emerald-300/80">{t(k("guardianGetsAlerts"))}</p>
            </div>
          </motion.div>
        ) : (
          <div className="rounded-xl bg-navy-900/70 border border-navy-700 p-3 text-center text-[10.5px] text-gray-300">{t(k("guardianScanning"))}</div>
        )}
      </div>
    </div>
  );
}

/**
 * The guardian's phone, drawn beside the main phone (ScrollStory companion): it slides in,
 * frames the QR code in its camera view, reads it, and confirms.
 */
function GuardianScanner() {
  const { t } = useTranslation();
  const done = useElapsed() >= SCAN_DONE_MS;
  return (
    <motion.div
      initial={{ x: 60, y: 30, rotate: 0, opacity: 0 }}
      animate={{ x: 0, y: 0, rotate: -8, opacity: 1 }}
      transition={{ type: "spring", stiffness: 120, damping: 16, delay: 0.2 }}
      className="flex flex-col items-center"
    >
      <div className="relative w-[118px] h-[220px] rounded-[24px] border-4 border-navy-600 bg-navy-900 shadow-2xl shadow-black/70 overflow-hidden">
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-10 h-3 bg-navy-800 rounded-b-lg z-20" />
        <p className="pt-5 text-center text-[8.5px] font-semibold text-white">{t("guardian.scanQr")}</p>

        {/* camera view */}
        <div className="relative mx-2.5 mt-2 h-[120px] rounded-lg bg-black/80 flex items-center justify-center overflow-hidden">
          <motion.div
            initial={{ scale: 0.6, opacity: 0.3 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ delay: 0.9, duration: 0.8 }}
            className="p-1 bg-white rounded-sm"
          >
            <QrGrid cell="w-[4px] h-[4px]" gap="gap-[1px]" />
          </motion.div>
          {/* viewfinder corners */}
          {["top-2 left-2 border-t-2 border-l-2", "top-2 right-2 border-t-2 border-r-2", "bottom-2 left-2 border-b-2 border-l-2", "bottom-2 right-2 border-b-2 border-r-2"].map((c) => (
            <span key={c} className={`absolute w-4 h-4 ${c} ${done ? "border-emerald-400" : "border-white/80"} transition-colors`} />
          ))}
          {!done && (
            <motion.span
              className="absolute left-3 right-3 h-0.5 bg-emerald-400 shadow-[0_0_8px_2px_rgba(52,211,153,0.7)]"
              initial={{ top: "15%" }}
              animate={{ top: ["15%", "85%", "15%"] }}
              transition={{ duration: 1.4, repeat: Infinity, ease: "easeInOut", delay: 0.9 }}
            />
          )}
          {done && (
            <motion.div
              initial={{ opacity: 0, scale: 0.6 }}
              animate={{ opacity: 1, scale: 1 }}
              className="absolute inset-0 bg-emerald-500/80 flex items-center justify-center text-white text-3xl font-bold"
            >
              ✓
            </motion.div>
          )}
        </div>
        <p className={`mt-2 px-2 text-center text-[8px] leading-tight ${done ? "text-emerald-300" : "text-muted"}`}>
          {done ? t(k("scannerDone")) : t("guardian.scanHint")}
        </p>
      </div>
      <p className="mt-2 text-[11px] font-medium text-emerald-300">{t(k("yourPhone"))}</p>
    </motion.div>
  );
}

// 5 ─ Guardian: live alerts ──────────────────────────────────────────────────
const RISKS = [
  { key: "riskMedium", bar: "bg-yellow-400", badge: "text-yellow-300 border-yellow-400/60 bg-yellow-400/10" },
  { key: "riskHigh", bar: "bg-orange-500", badge: "text-orange-300 border-orange-400/60 bg-orange-400/10" },
  { key: "riskHighest", bar: "bg-red-500", badge: "text-red-300 border-red-400/70 bg-red-500/15" },
] as const;

const LEGEND = [
  { key: "riskLowest", dot: "bg-emerald-400" },
  { key: "riskLow", dot: "bg-sky-400" },
  { key: "riskMedium", dot: "bg-yellow-400" },
  { key: "riskHigh", dot: "bg-orange-500" },
  { key: "riskHighest", dot: "bg-red-500" },
] as const;

function LiveAlerts() {
  const { t } = useTranslation();
  const ms = useElapsed();
  const level = ms < 1600 ? 0 : ms < 3200 ? 1 : 2;
  const risk = RISKS[level];
  const secs = 58 + Math.floor(ms / 1000);
  return (
    <div className="h-full flex flex-col px-3">
      <p className="mt-5 px-1 text-white font-bold text-sm">{t("alerts.title")}</p>
      <p className="mt-2 px-1 text-[9.5px] uppercase tracking-wider text-muted">{t("alerts.guardingSection")}</p>

      {/* live alert */}
      <motion.div
        initial={{ opacity: 0, y: -12 }}
        animate={{ opacity: 1, y: 0 }}
        className="relative mt-2 rounded-xl bg-navy-900/80 border border-orange-400/40 overflow-hidden"
      >
        <motion.span
          className={`absolute left-0 inset-y-0 w-1 ${risk.bar} transition-colors duration-500`}
          animate={{ opacity: [1, 0.5, 1] }}
          transition={{ duration: 1.2, repeat: Infinity }}
        />
        <div className="pl-3.5 pr-2.5 py-2.5">
          <div className="flex items-center gap-1.5">
            <motion.span
              key={risk.key}
              initial={{ scale: 1.25 }}
              animate={{ scale: 1 }}
              className={`rounded-md border px-1.5 py-0.5 text-[9px] font-bold ${risk.badge}`}
            >
              {t(`alerts.${risk.key}`)}
            </motion.span>
            <motion.span
              className="rounded-md border border-orange-400/60 bg-orange-500/15 px-1.5 py-0.5 text-[9px] font-bold text-orange-300"
              animate={{ opacity: [1, 0.4, 1] }}
              transition={{ duration: 1, repeat: Infinity }}
            >
              ● LIVE
            </motion.span>
            <span className="ml-auto text-[9px] text-muted">{t(k("now"))}</span>
          </div>
          <p className="mt-1.5 text-[11.5px] font-semibold text-white">{t(k("protectedName"))}</p>
          <p className="text-[9.5px] text-muted">{t("alerts.callerLabel")} +373 6•• ••• 42</p>
          {level >= 1 && (
            <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="mt-1 text-[9.5px] text-gray-300">
              {t("alerts.category")}: <span className="text-amber-200 font-semibold">{t("landing.howItWorks.scene.category")}</span>
            </motion.p>
          )}
          {level >= 2 && (
            <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="mt-0.5 text-[9.5px] italic text-gray-400">
              {t("landing.howItWorks.scene.guardianExcerpt")}
            </motion.p>
          )}
          <p className="mt-1 text-right text-[9.5px] font-semibold text-orange-300 tabular-nums">
            ▶ {t("alerts.durationMinsAndSecs", { m: Math.floor(secs / 60), s: String(secs % 60).padStart(2, "0") })}
          </p>
        </div>
      </motion.div>

      {/* earlier alert */}
      <div className="relative mt-2 rounded-xl bg-navy-900/50 border border-navy-700 overflow-hidden opacity-70">
        <span className="absolute left-0 inset-y-0 w-1 bg-yellow-400" />
        <div className="pl-3.5 pr-2.5 py-2">
          <div className="flex items-center gap-1.5">
            <span className="rounded-md border border-yellow-400/60 bg-yellow-400/10 px-1.5 py-0.5 text-[9px] font-bold text-yellow-300">{t("alerts.riskMedium")}</span>
            <span className="ml-auto text-[9px] text-muted">{t(k("twoDaysAgo"))} · {t("alerts.seen")}</span>
          </div>
          <p className="mt-1 text-[9.5px] text-gray-400">
            {t("alerts.category")}: {t("landing.howItWorks.scene.checkCard")}
          </p>
        </div>
      </div>

      <div className="mt-auto mb-9 flex flex-wrap justify-center gap-x-2 gap-y-1">
        {LEGEND.map((l) => (
          <span key={l.key} className="flex items-center gap-1 text-[8.5px] text-muted">
            <span className={`w-1.5 h-1.5 rounded-full ${l.dot}`} />
            {t(`alerts.${l.key}`)}
          </span>
        ))}
      </div>
    </div>
  );
}

// 6 ─ Guardian: step in with a call ──────────────────────────────────────────
const CONNECT_MS = 2600;

function CallThem() {
  const { t } = useTranslation();
  const ms = useElapsed();
  const connected = ms >= CONNECT_MS;
  const secs = Math.max(0, Math.floor((ms - CONNECT_MS) / 1000));
  return (
    <div className="h-full flex flex-col items-center px-3">
      <div className="mt-3 w-full flex items-center gap-1.5 rounded-xl bg-red-500/15 border border-red-400/50 px-2.5 py-1.5">
        <motion.span className="w-1.5 h-1.5 rounded-full bg-red-400" animate={{ opacity: [1, 0.2, 1] }} transition={{ duration: 1, repeat: Infinity }} />
        <span className="text-[9.5px] font-semibold text-red-200 truncate">
          {t(k("protectedName"))} · {t("alerts.riskHighest")} · {t("landing.howItWorks.scene.category")}
        </span>
      </div>

      <div className="mt-10 relative w-20 h-20 flex items-center justify-center">
        {!connected &&
          [0, 1].map((i) => (
            <motion.span
              key={i}
              className="absolute inset-0 rounded-full border-2 border-emerald-400/50"
              initial={{ scale: 0.9, opacity: 0.8 }}
              animate={{ scale: 1.6, opacity: 0 }}
              transition={{ duration: 1.6, repeat: Infinity, delay: i * 0.8 }}
            />
          ))}
        <div className="w-20 h-20 rounded-full bg-navy-700 flex items-center justify-center text-2xl">👵</div>
      </div>
      <p className="mt-4 text-white font-semibold text-base">{t(k("protectedName"))}</p>
      <p className={`mt-1 text-xs tabular-nums ${connected ? "text-emerald-400" : "text-muted"}`}>
        {connected ? `${t(k("connected"))} · 00:${String(secs).padStart(2, "0")}` : t(k("calling"))}
      </p>

      <div className="mt-auto mb-10 w-full flex flex-col items-center gap-4">
        <p className="text-center text-[10px] text-gray-300 leading-snug px-2">{t(k("callHint"))}</p>
        <div className="w-12 h-12 rounded-full bg-red-500 flex items-center justify-center text-white">
          <PhoneIcon className="rotate-[135deg]" />
        </div>
      </div>
    </div>
  );
}

/** Mom's phone beside the guardian's: the guardian's call arrives while the scam call is on. */
function CallWaiting() {
  const { t } = useTranslation();
  const answered = useElapsed() >= CONNECT_MS;
  return (
    <motion.div
      initial={{ x: 60, y: 30, rotate: 0, opacity: 0 }}
      animate={{ x: 0, y: 0, rotate: -8, opacity: 1 }}
      transition={{ type: "spring", stiffness: 120, damping: 16, delay: 0.2 }}
      className="flex flex-col items-center"
    >
      <div className="relative w-[118px] h-[220px] rounded-[24px] border-4 border-navy-600 bg-navy-900 shadow-2xl shadow-black/70 overflow-hidden px-2">
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-10 h-3 bg-navy-800 rounded-b-lg z-20" />
        <div className="mt-5 rounded-md bg-red-600 px-1 py-1 text-center text-[7px] font-bold leading-tight text-white">
          ⚠️ {t("landing.howItWorks.scene.warningTitle")}
        </div>
        <p className="mt-3 text-center text-[8px] text-muted">{answered ? t(k("connected")) : t(k("callWaiting"))}</p>
        <p className="mt-0.5 text-center text-[11px] font-semibold text-white">{t(k("guardianName"))}</p>
        <p className="text-center text-[7.5px] text-muted">{t(k("guardianRole"))}</p>
        {answered ? (
          <motion.div
            initial={{ scale: 0.7, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            className="mx-auto mt-5 w-11 h-11 rounded-full bg-emerald-500/25 border border-emerald-400 flex items-center justify-center text-emerald-300 text-lg"
          >
            ✓
          </motion.div>
        ) : (
          <div className="mt-5 flex justify-around">
            <span className="w-8 h-8 rounded-full bg-red-500 flex items-center justify-center text-white">
              <PhoneIcon className="w-3.5 h-3.5 rotate-[135deg]" />
            </span>
            <motion.span
              className="w-8 h-8 rounded-full bg-emerald-500 flex items-center justify-center text-white"
              animate={{ y: [0, -4, 0] }}
              transition={{ duration: 0.8, repeat: Infinity }}
            >
              <PhoneIcon className="w-3.5 h-3.5" />
            </motion.span>
          </div>
        )}
      </div>
      <p className="mt-2 text-[11px] font-medium text-gray-300">{t(k("theirPhone"))}</p>
    </motion.div>
  );
}

// 7 ─ Optional sharing, each behind its own consent ──────────────────────────
function Consents() {
  const { t } = useTranslation();
  const tick = useTicker(1000);
  const agreed = tick >= 3;
  return (
    <div className="h-full flex flex-col px-3 relative">
      <p className="mt-6 px-1 text-white font-bold text-sm">{t(k("settingsTitle"))}</p>
      <div className="mt-3 flex flex-col gap-1.5">
        {[
          { label: t("guardianSharing.settingLabel"), on: agreed },
          { label: t("serverTranscription.settingLabel"), on: false },
        ].map((row) => (
          <div key={row.label} className="flex items-center justify-between gap-2 rounded-xl bg-navy-900/70 border border-navy-700 px-3 py-2.5">
            <span className="text-[10.5px] text-gray-200 leading-snug">{row.label}</span>
            <Toggle on={row.on} />
          </div>
        ))}
      </div>
      <p className="mt-2 px-1 text-[10px] text-muted">{t(k("offByDefault"))}</p>

      {tick >= 1 && !agreed && (
        <motion.div
          initial={{ y: 120 }}
          animate={{ y: 0 }}
          transition={{ type: "spring", stiffness: 220, damping: 24 }}
          className="absolute left-0 right-0 bottom-0 rounded-t-3xl bg-[#1f2a37] border-t border-navy-600 px-4 pt-4 pb-10"
        >
          <p className="text-[12px] font-bold text-white leading-snug">{t("guardianSharing.consentTitle")}</p>
          <p className="mt-1.5 text-[10px] text-gray-300 leading-snug line-clamp-4">{t("guardianSharing.consentWhat")}</p>
          <div className="mt-3 grid grid-cols-2 gap-2 text-[10.5px] font-semibold text-center">
            <span className="rounded-lg border border-navy-600 py-1.5 text-muted">{t("guardianSharing.cancel")}</span>
            <motion.span
              className="rounded-lg bg-sky-400 py-1.5 text-navy-900"
              animate={{ scale: [1, 0.94, 1] }}
              transition={{ delay: 1.3, duration: 0.3 }}
            >
              {t("guardianSharing.agree")}
            </motion.span>
          </div>
        </motion.div>
      )}
    </div>
  );
}

// 8 ─ Protected ──────────────────────────────────────────────────────────────
function Protected() {
  const { t } = useTranslation();
  return (
    <div className="h-full flex flex-col items-center px-4">
      <div className="relative mt-12 w-28 h-28 flex items-center justify-center">
        {[0, 1].map((i) => (
          <motion.span
            key={i}
            className="absolute inset-0 rounded-full border-2 border-emerald-400/40"
            initial={{ scale: 0.9, opacity: 0.7 }}
            animate={{ scale: 1.5, opacity: 0 }}
            transition={{ duration: 2.4, repeat: Infinity, delay: i * 1.2 }}
          />
        ))}
        <motion.div
          initial={{ scale: 0.6, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ type: "spring", stiffness: 200, damping: 14 }}
          className="w-24 h-24 rounded-full bg-emerald-500/15 border-2 border-emerald-400 flex items-center justify-center"
        >
          <ShieldIcon size={48} />
        </motion.div>
      </div>
      <p className="mt-6 text-emerald-300 font-bold text-base">{t("home.protectionActive")}</p>
      <p className="mt-1 text-center text-[10.5px] text-muted px-2">{t("home.protectionActiveSubtitle")}</p>

      <div className="mt-auto mb-10 w-full flex flex-col gap-1.5">
        {(["readyCalls", "readyGuardian"] as const).map((key, i) => (
          <motion.div
            key={key}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.8 + i * 0.3 }}
            className="flex items-center gap-2 rounded-xl bg-navy-900/70 border border-navy-700 px-3 py-2 text-[10.5px] text-gray-200"
          >
            <span className="text-emerald-400">✓</span>
            {t(k(key))}
          </motion.div>
        ))}
      </div>
    </div>
  );
}

export const INSTALL_SCENES = [Download, Permissions, Overlay, Guardian, LiveAlerts, CallThem, Consents, Protected];
/** Second device drawn beside the main phone, per step (null: none). */
export const INSTALL_COMPANIONS = [null, null, null, GuardianScanner, null, CallWaiting, null, null];
