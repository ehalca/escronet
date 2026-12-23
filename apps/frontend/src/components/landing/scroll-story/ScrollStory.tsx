"use client";

import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import Link from "next/link";
import { AnimatePresence, MotionConfig, motion, useInView } from "framer-motion";

/**
 * Scroll story used by "How it works" and the setup section. Large screens: a sticky phone
 * on the left shows the scene of the step whose caption crosses the middle of the viewport.
 * Small screens: each step shows its own phone above the caption, mounted when it scrolls
 * into view. Scenes start their animations on mount, so timers never run off screen.
 */

export type StoryStep = {
  key: string;
  /** Static Tailwind classes, e.g. "text-sky-400" / "bg-sky-400" (kept literal for Tailwind). */
  accent: string;
  dot: string;
  title: string;
  body: string;
  link?: { href: string; label: string };
};

export function PhoneFrame({ children, compact = false }: { children: ReactNode; compact?: boolean }) {
  return (
    <div
      className={`relative mx-auto rounded-[40px] border-4 border-navy-700 bg-navy-800 shadow-2xl shadow-black/60 overflow-hidden ${
        compact ? "w-[230px] h-[460px]" : "w-[260px] h-[520px]"
      }`}
    >
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-24 h-7 bg-navy-900 rounded-b-2xl z-20" />
      <div className="absolute inset-0 pt-9">{children}</div>
    </div>
  );
}

export function PhoneIcon({ className = "" }: { className?: string }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1z" />
    </svg>
  );
}

function Caption({ step, label, active }: { step: StoryStep; label: string; active: boolean }) {
  return (
    <div className={`transition-opacity duration-500 ${active ? "lg:opacity-100" : "lg:opacity-35"}`}>
      <div className={`text-xs font-bold uppercase tracking-widest ${step.accent} mb-2`}>{label}</div>
      <h3 className="text-2xl sm:text-3xl font-bold text-white mb-3">{step.title}</h3>
      <p className="text-muted text-base sm:text-lg leading-relaxed max-w-md">{step.body}</p>
      {step.link && (
        <Link href={step.link.href} className={`mt-4 inline-flex items-center gap-1 text-sm font-medium ${step.accent} hover:underline`}>
          {step.link.label}
        </Link>
      )}
    </div>
  );
}

/** Whose phone the scene shows ("Mom's phone", "Your phone"), as a pill above it. */
function PhoneLabel({ label }: { label: string }) {
  return (
    <div className="mb-3 flex justify-center">
      <span className="rounded-full border border-navy-600 bg-navy-800/80 px-3 py-1 text-xs font-medium text-gray-300">{label}</span>
    </div>
  );
}

function InlineScene({ Scene, Companion, label }: { Scene: ComponentType; Companion?: ComponentType | null; label?: string | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, { once: true, amount: 0.3 });
  return (
    <div ref={ref} className="lg:hidden mb-8 relative">
      {label && <PhoneLabel label={label} />}
      <PhoneFrame compact>{seen && <Scene />}</PhoneFrame>
      {seen && Companion && (
        <div className="absolute right-0 bottom-6 scale-[0.8] origin-bottom-right">
          <Companion />
        </div>
      )}
    </div>
  );
}

export function ScrollStory({
  id,
  title,
  subtitle,
  steps,
  scenes,
  companions,
  phoneLabels,
  stepLabel,
  footer,
  className = "",
}: {
  id: string;
  title: string;
  subtitle?: string;
  steps: StoryStep[];
  scenes: ComponentType[];
  /** Optional second device drawn beside the phone for a step, mounted with its scene. */
  companions?: (ComponentType | null)[];
  /** Optional per-step label naming whose phone is shown. */
  phoneLabels?: (string | null)[];
  stepLabel: (n: number) => string;
  footer?: ReactNode;
  className?: string;
}) {
  const [active, setActive] = useState(0);
  const stepRefs = useRef<(HTMLLIElement | null)[]>([]);

  // The step whose block crosses the middle band of the viewport is the active one.
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) setActive(Number((e.target as HTMLElement).dataset.step));
        }
      },
      { rootMargin: "-45% 0px -45% 0px" },
    );
    stepRefs.current.forEach((el) => el && observer.observe(el));
    return () => observer.disconnect();
  }, []);

  const goTo = (i: number) => stepRefs.current[i]?.scrollIntoView({ behavior: "smooth", block: "center" });
  const ActiveScene = scenes[active];
  const ActiveCompanion = companions?.[active] ?? null;

  return (
    <MotionConfig reducedMotion="user">
      <section id={id} className={`py-24 px-6 ${className}`}>
        <div className="max-w-6xl mx-auto">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, margin: "-80px" }}
            transition={{ duration: 0.6 }}
            className="text-center mb-12 lg:mb-4"
          >
            <h2 className="text-3xl sm:text-4xl font-bold text-white">{title}</h2>
            {subtitle && <p className="mt-4 text-muted text-lg max-w-2xl mx-auto">{subtitle}</p>}
          </motion.div>

          <div className="lg:grid lg:grid-cols-2 lg:gap-16">
            <div className="hidden lg:block">
              <div className="sticky top-0 h-screen flex items-center justify-center gap-8">
                <nav className="flex flex-col gap-3" aria-label={title}>
                  {steps.map((s, i) => (
                    <button
                      key={s.key}
                      type="button"
                      onClick={() => goTo(i)}
                      aria-label={stepLabel(i + 1)}
                      aria-current={active === i ? "step" : undefined}
                      className={`w-2 rounded-full transition-all duration-300 ${active === i ? `h-8 ${s.dot}` : "h-2 bg-navy-600 hover:bg-navy-700"}`}
                    />
                  ))}
                </nav>
                <div className="relative">
                {phoneLabels?.[active] && (
                  <div className="absolute -top-11 inset-x-0">
                    <PhoneLabel label={phoneLabels[active]!} />
                  </div>
                )}
                <PhoneFrame>
                  <AnimatePresence mode="wait">
                    <motion.div
                      key={active}
                      className="h-full"
                      initial={{ opacity: 0, x: 24 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: -24 }}
                      transition={{ duration: 0.35 }}
                    >
                      <ActiveScene />
                    </motion.div>
                  </AnimatePresence>
                </PhoneFrame>
                <AnimatePresence>
                  {ActiveCompanion && (
                    <motion.div
                      key={active}
                      className="absolute -right-28 bottom-10 z-30"
                      exit={{ opacity: 0, x: 40, transition: { duration: 0.25 } }}
                    >
                      <ActiveCompanion />
                    </motion.div>
                  )}
                </AnimatePresence>
                </div>
              </div>
            </div>

            <ol className="flex flex-col gap-20 lg:gap-0">
              {steps.map((s, i) => (
                <li
                  key={s.key}
                  ref={(el) => {
                    stepRefs.current[i] = el;
                  }}
                  data-step={i}
                  className="lg:min-h-[80vh] flex flex-col justify-center"
                >
                  <InlineScene Scene={scenes[i]} Companion={companions?.[i]} label={phoneLabels?.[i]} />
                  <Caption step={s} label={stepLabel(i + 1)} active={active === i} />
                </li>
              ))}
            </ol>
          </div>

          {footer}
        </div>
      </section>
    </MotionConfig>
  );
}
