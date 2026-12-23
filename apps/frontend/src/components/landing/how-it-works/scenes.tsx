"use client";

import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { useTranslation } from "react-i18next";
import { ShieldIcon } from "../ShieldIcon";
import { PhoneIcon } from "../scroll-story/ScrollStory";

/**
 * The six phone screens of the "How it works" story (ScrollStory), one per step.
 */

const CALLER = "+373 6•• ••• 42";
const k = (key: string) => `landing.howItWorks.scene.${key}`;

// Deterministic bar heights (no Math.random: the page is server-rendered first).
const BARS = [0.35, 0.6, 0.9, 0.5, 0.75, 1, 0.55, 0.3, 0.7, 0.95, 0.45, 0.65, 0.85, 0.4, 0.6, 0.9, 0.5, 0.3, 0.8, 0.55];

function Waveform({ bars = BARS, color = "bg-sky-400", height = 48 }: { bars?: number[]; color?: string; height?: number }) {
  return (
    <div className="flex items-center justify-center gap-[3px]" style={{ height }} aria-hidden>
      {bars.map((h, i) => (
        <motion.span
          key={i}
          className={`w-[4px] rounded-full ${color}`}
          initial={{ height: 4 }}
          animate={{ height: [height * h * 0.3, height * h, height * h * 0.5] }}
          transition={{ duration: 0.9, repeat: Infinity, repeatType: "mirror", delay: (i % 7) * 0.08 }}
        />
      ))}
    </div>
  );
}

function CallerHeader({ timer }: { timer?: string }) {
  return (
    <div className="text-center pt-4">
      <p className="text-white font-semibold text-sm tracking-wide">{CALLER}</p>
      {timer && <p className="text-emerald-400 text-xs mt-1 tabular-nums">{timer}</p>}
    </div>
  );
}

function useTicker(start: number, stepMs: number) {
  const [n, setN] = useState(start);
  useEffect(() => {
    const id = setInterval(() => setN((v) => v + 1), stepMs);
    return () => clearInterval(id);
  }, [stepMs]);
  return n;
}

const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

// 1 ─ Unknown number calls ────────────────────────────────────────────────────
function IncomingCall() {
  const { t } = useTranslation();
  return (
    <div className="h-full flex flex-col items-center justify-between pb-10 px-4">
      <motion.div
        initial={{ opacity: 0, y: -10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 1.2, duration: 0.5 }}
        className="mt-3 flex items-center gap-1.5 rounded-full bg-emerald-500/15 border border-emerald-400/40 px-3 py-1"
      >
        <ShieldIcon size={12} />
        <span className="text-[10px] font-semibold text-emerald-300">{t(k("protectionOn"))}</span>
      </motion.div>

      <div className="flex flex-col items-center">
        <div className="relative w-24 h-24 flex items-center justify-center">
          {[0, 1, 2].map((i) => (
            <motion.span
              key={i}
              className="absolute inset-0 rounded-full border-2 border-sky-400/50"
              initial={{ scale: 0.8, opacity: 0.8 }}
              animate={{ scale: 1.8, opacity: 0 }}
              transition={{ duration: 2, repeat: Infinity, delay: i * 0.65, ease: "easeOut" }}
            />
          ))}
          <div className="w-20 h-20 rounded-full bg-navy-700 flex items-center justify-center text-3xl text-sky-300 font-bold">?</div>
        </div>
        <p className="mt-6 text-muted text-xs">{t(k("unknownNumber"))}</p>
        <CallerHeader />
        <motion.span
          initial={{ opacity: 0, scale: 0.8 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ delay: 0.6, type: "spring" }}
          className="mt-3 rounded-full bg-amber-500/15 border border-amber-400/40 px-2.5 py-0.5 text-[10px] text-amber-300"
        >
          {t(k("notInContacts"))}
        </motion.span>
      </div>

      <div className="w-full flex justify-around">
        <div className="flex flex-col items-center gap-1.5">
          <div className="w-12 h-12 rounded-full bg-red-500 flex items-center justify-center text-white"><PhoneIcon className="rotate-[135deg]" /></div>
          <span className="text-[10px] text-muted">{t(k("decline"))}</span>
        </div>
        <div className="flex flex-col items-center gap-1.5">
          <motion.div
            animate={{ y: [0, -6, 0] }}
            transition={{ duration: 1, repeat: Infinity }}
            className="w-12 h-12 rounded-full bg-emerald-500 flex items-center justify-center text-white"
          >
            <PhoneIcon />
          </motion.div>
          <span className="text-[10px] text-muted">{t(k("answer"))}</span>
        </div>
      </div>
    </div>
  );
}

// 2 ─ Listens in 15-second pieces ─────────────────────────────────────────────
function Listening() {
  const { t } = useTranslation();
  const seconds = useTicker(31, 1000);
  return (
    <div className="h-full flex flex-col px-4">
      <CallerHeader timer={mmss(seconds)} />
      <div className="mt-4 mx-auto flex items-center gap-1.5 rounded-full bg-purple-500/15 border border-purple-400/40 px-3 py-1">
        <motion.span className="w-1.5 h-1.5 rounded-full bg-purple-400" animate={{ opacity: [1, 0.2, 1] }} transition={{ duration: 1.2, repeat: Infinity }} />
        <span className="text-[10px] font-semibold text-purple-200">{t(k("listening"))}</span>
      </div>
      <div className="mt-8">
        <Waveform color="bg-purple-400" />
      </div>

      <div className="mt-auto mb-10 flex flex-col gap-2">
        {[1, 2, 3].map((n) => (
          <div key={n} className="rounded-xl bg-navy-900/70 border border-navy-700 px-3 py-2">
            <div className="flex justify-between text-[10px]">
              <span className="text-gray-300">{t(k("piece"), { n })}</span>
              <span className={n === 1 ? "text-emerald-400" : "text-muted"}>{n === 1 ? `✓ ${t(k("deleted"))}` : t(k("pieceLength"))}</span>
            </div>
            <div className="mt-1.5 h-1 rounded-full bg-navy-700 overflow-hidden">
              {n === 1 && <div className="h-full w-full bg-emerald-500/70" />}
              {n === 2 && (
                <motion.div
                  className="h-full bg-purple-400"
                  initial={{ width: "0%" }}
                  animate={{ width: "100%" }}
                  transition={{ duration: 4, repeat: Infinity, ease: "linear" }}
                />
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// 3 ─ Speech becomes text ─────────────────────────────────────────────────────
function Transcribing() {
  const { t } = useTranslation();
  const full = `${t(k("transcriptBefore"))} ${t(k("transcriptPhrase"))}${t(k("transcriptAfter"))}`;
  const typed = Math.min(useTicker(0, 45), full.length);
  const where = Math.floor(useTicker(0, 2200) % 2);
  return (
    <div className="h-full flex flex-col px-4">
      <CallerHeader timer="00:47" />
      <div className="mt-5 opacity-60">
        <Waveform color="bg-indigo-400" height={28} bars={BARS.slice(0, 14)} />
      </div>
      <motion.div
        className="mx-auto my-2 text-indigo-300 text-lg"
        animate={{ y: [0, 4, 0] }}
        transition={{ duration: 1.2, repeat: Infinity }}
        aria-hidden
      >
        ↓
      </motion.div>
      <div className="rounded-2xl bg-navy-900/80 border border-indigo-400/30 p-3 min-h-[110px]">
        <p className="text-[12px] leading-relaxed text-gray-100">
          {full.slice(0, typed)}
          <motion.span className="inline-block w-[2px] h-3 bg-indigo-300 ml-0.5 align-middle" animate={{ opacity: [1, 0] }} transition={{ duration: 0.6, repeat: Infinity }} />
        </p>
      </div>
      <div className="mt-auto mb-10 flex flex-col gap-2">
        {(["onDevice", "onServer"] as const).map((key, i) => (
          <div
            key={key}
            className={`flex items-center gap-2 rounded-xl px-3 py-2 text-[10px] border transition-colors duration-500 ${
              where === i ? "bg-indigo-500/20 border-indigo-400/60 text-indigo-100" : "bg-navy-900/60 border-navy-700 text-muted"
            }`}
          >
            <span>{i === 0 ? "📱" : "☁️"}</span>
            {t(k(key))}
          </div>
        ))}
      </div>
    </div>
  );
}

const CHECKS = ["checkCode", "checkCard", "checkPassword", "checkTransfer", "checkRemote"] as const;

// 4 ─ Checked for scam signs ──────────────────────────────────────────────────
function Analysing() {
  const { t } = useTranslation();
  return (
    <div className="h-full flex flex-col px-4">
      <CallerHeader timer="00:48" />
      <div className="mt-6 rounded-2xl bg-navy-900/80 border border-navy-700 p-3">
        <p className="text-[12px] leading-relaxed text-gray-300">
          {t(k("transcriptBefore"))}{" "}
          <span className="relative inline-block">
            <motion.span
              className="absolute -inset-x-0.5 inset-y-0 rounded bg-amber-400/30 origin-left"
              initial={{ scaleX: 0 }}
              animate={{ scaleX: 1 }}
              transition={{ delay: 0.5, duration: 0.6 }}
            />
            <span className="relative text-amber-200 font-semibold">{t(k("transcriptPhrase"))}</span>
          </span>
          {t(k("transcriptAfter"))}
        </p>
      </div>

      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 1.2 }}
        className="mt-4 mx-auto flex items-center gap-1.5 rounded-full bg-amber-500/15 border border-amber-400/50 px-3 py-1"
      >
        <span className="text-[11px]">🔑</span>
        <span className="text-[10px] font-semibold text-amber-200">{t(k("category"))}</span>
      </motion.div>

      <ul className="mt-4 flex flex-col gap-1.5 px-1">
        {CHECKS.map((key, i) => (
          <motion.li
            key={key}
            initial={{ opacity: 0, x: -8 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: 0.2 + i * 0.12 }}
            className={`flex items-center gap-2 text-[10.5px] ${i === 0 ? "text-amber-200 font-semibold" : "text-muted"}`}
          >
            <span className={`w-3.5 h-3.5 rounded-full flex items-center justify-center text-[8px] ${i === 0 ? "bg-amber-400 text-navy-900" : "border border-navy-600"}`}>
              {i === 0 ? "!" : ""}
            </span>
            {t(k(key))}
          </motion.li>
        ))}
      </ul>

      <div className="mt-auto mb-10 rounded-xl bg-navy-900/70 border border-navy-700 p-3">
        <div className="flex justify-between text-[10px] mb-1.5">
          <span className="text-gray-300">{t(k("risk"))}</span>
          <motion.span className="text-red-400 font-bold" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 2.4 }}>
            {t(k("riskHigh"))}
          </motion.span>
        </div>
        <div className="h-2 rounded-full bg-navy-700 overflow-hidden">
          <motion.div
            className="h-full rounded-full bg-gradient-to-r from-amber-400 to-red-500"
            initial={{ width: "5%" }}
            animate={{ width: "92%" }}
            transition={{ delay: 1.4, duration: 1, ease: "easeOut" }}
          />
        </div>
      </div>
    </div>
  );
}

// 5 ─ Warning, also on the lock screen ────────────────────────────────────────
function Warning() {
  const { t } = useTranslation();
  return (
    <div className="h-full flex flex-col items-center px-3 bg-gradient-to-b from-navy-900 to-navy-800">
      <p className="mt-5 text-white/80 text-4xl font-light tabular-nums">9:41</p>
      <p className="text-muted text-[10px] mt-1">🔒</p>
      <motion.div
        initial={{ opacity: 0, scale: 0.85, y: 20 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ delay: 0.4, type: "spring", stiffness: 220, damping: 18 }}
        className="mt-5 w-full rounded-2xl bg-red-600 p-4 text-center shadow-xl shadow-red-900/50"
      >
        <motion.div className="text-3xl" animate={{ scale: [1, 1.15, 1] }} transition={{ duration: 1.4, repeat: Infinity }}>
          ⚠️
        </motion.div>
        <p className="mt-2 text-white font-extrabold text-[12px] leading-tight">{t(k("warningTitle"))}</p>
        <p className="mt-2 text-white/90 text-[10.5px] leading-snug">{t(k("warningBody"))}</p>
        <div className="mt-3 rounded-lg bg-white text-red-700 text-[11px] font-bold py-1.5">{t(k("warningButton"))}</div>
      </motion.div>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ delay: 1.4 }}
        className="mt-auto mb-10 flex items-center gap-1.5 rounded-full bg-navy-700/70 px-3 py-1 text-[10px] text-gray-200"
      >
        🔒 {t(k("lockScreen"))}
      </motion.div>
    </div>
  );
}

// 6 ─ Guardian is alerted ─────────────────────────────────────────────────────
function Guardian() {
  const { t } = useTranslation();
  return (
    <div className="h-full flex flex-col px-3 bg-gradient-to-b from-emerald-950/40 to-navy-800">
      <motion.div
        initial={{ y: -80, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ delay: 0.3, type: "spring", stiffness: 200, damping: 20 }}
        className="mt-4 rounded-2xl bg-white/95 p-3 shadow-xl"
      >
        <div className="flex items-center gap-1.5 text-[9px] text-gray-500">
          <ShieldIcon size={11} />
          {t(k("guardianApp"))}
        </div>
        <p className="mt-1 text-[12px] font-bold text-gray-900 leading-tight">🚨 {t(k("guardianTitle"))}</p>
        <p className="text-[10.5px] text-gray-600 mt-0.5">{t(k("guardianBody"))}</p>
        <p className="text-[10px] text-gray-500 italic mt-1">{t(k("guardianExcerpt"))}</p>
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 1.2 }}
          className="mt-2 rounded-lg bg-emerald-600 text-white text-[11px] font-semibold py-1.5 flex items-center justify-center gap-1.5"
        >
          <PhoneIcon className="w-3 h-3" /> {t(k("guardianCall"))}
        </motion.div>
      </motion.div>

      <div className="mt-6 grid grid-cols-4 gap-3 px-2 opacity-30" aria-hidden>
        {Array.from({ length: 12 }, (_, i) => (
          <div key={i} className="aspect-square rounded-xl bg-navy-600" />
        ))}
      </div>

      <motion.div
        className="mt-auto mb-10 mx-auto w-14 h-14 rounded-full bg-emerald-500/20 border border-emerald-400/50 flex items-center justify-center text-2xl"
        animate={{ rotate: [0, -12, 12, -12, 0] }}
        transition={{ duration: 0.8, repeat: Infinity, repeatDelay: 1.2 }}
        aria-hidden
      >
        🔔
      </motion.div>
    </div>
  );
}

export const SCENES = [IncomingCall, Listening, Transcribing, Analysing, Warning, Guardian];
