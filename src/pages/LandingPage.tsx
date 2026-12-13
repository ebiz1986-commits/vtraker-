import React, { useEffect, useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { signInWithEmailAndPassword, createUserWithEmailAndPassword } from 'firebase/auth';
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { ShieldCheck, Lock, RefreshCw, ArrowRight } from 'lucide-react';
import { InstallPWA } from '../components/InstallPWA';
import { clearBrowserCacheMemory } from '../lib/cacheUtils';
import { motion, AnimatePresence } from 'motion/react';

export default function LandingPage() {
  const { user, profile, loading } = useAuth();
  useTheme();
  const navigate = useNavigate();
  const [pin, setPin] = useState('');
  const [loginError, setLoginError] = useState('');
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [isInstallOpen, setIsInstallOpen] = useState(false);
  const [isStandalone, setIsStandalone] = useState(false);

  // Custom interaction states
  const [isFocused, setIsFocused] = useState(false);
  const [shake, setShake] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const checkStandalone = () => {
      const standalone = window.matchMedia('(display-mode: standalone)').matches || (window.navigator as any).standalone === true;
      setIsStandalone(standalone);
    };
    checkStandalone();
  }, []);

  useEffect(() => {
    if (!loading && user && profile && !isLoggingIn && !isSuccess) {
      navigate('/dashboard');
    }
  }, [user, profile, loading, isLoggingIn, navigate, isSuccess]);

  const handlePinLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    if (!pin || pin.length < 6) return;

    // Clear browser cache memory to guarantee fresh state clean of prior session traces
    clearBrowserCacheMemory();

    setIsLoggingIn(true);
    const generatedEmail = `${pin}@sanken.app`;

    try {
      let result;
      try {
        result = await signInWithEmailAndPassword(auth, generatedEmail, pin);
      } catch (authError: any) {
        // Dynamically register the user if they do not exist yet on this Firebase instance for seamless staging
        const isAuthCredentialIssue = authError.code === 'auth/invalid-credential' ||
                                      authError.code === 'auth/user-not-found' ||
                                      authError.message?.toLowerCase().includes('invalid-credential') ||
                                      authError.message?.toLowerCase().includes('user-not-found');

        if (isAuthCredentialIssue && pin.length >= 6) {
          try {
            result = await createUserWithEmailAndPassword(auth, generatedEmail, pin);
          } catch (createError: any) {
            if (createError.code === 'auth/email-already-in-use' || createError.message?.toLowerCase().includes('email-already-in-use')) {
              throw new Error("Incorrect PIN entered for this user account.");
            }
            throw authError; // propagate original error
          }
        } else {
          throw authError; // propagate actual error
        }
      }

      const loggedUser = result.user;

      const userDocRef = doc(db, 'users', loggedUser.uid);
      const userDoc = await getDoc(userDocRef);

      const role = pin === '445566' ? 'admin' : pin === '222222' ? 'driver' : 'user';

      if (!userDoc.exists()) {
        const emailLocalPart = loggedUser.email ? loggedUser.email.split('@')[0] : '';
        const defaultName = loggedUser.displayName || emailLocalPart || 'Unknown User';
        const userData: any = {
          userId: loggedUser.uid,
          email: loggedUser.email,
          name: defaultName,
          role,
          createdAt: serverTimestamp()
        };
        try {
          await setDoc(userDocRef, userData);
        } catch (error) {
          handleFirestoreError(error, OperationType.CREATE, 'users');
        }
      } else if (pin === '445566' || pin === '222222') {
        const data = userDoc.data();
        if (data && data.role !== role) {
           try {
             await setDoc(userDocRef, { role }, { merge: true });
           } catch (e) {
             console.error("Failed to update user role", e);
           }
         }
      }

      // Brief success flash before routing to the dashboard
      setIsSuccess(true);
      setTimeout(() => {
        navigate('/dashboard');
      }, 500);

    } catch (error: any) {
      console.error("PIN Login failed:", error);
      const rawMessage = String(error?.message || '');
      const isQuotaOrLimitIssue =
        error?.code === 'resource-exhausted' ||
        /quota|resource-exhausted|exceeded|free tier|quota limit|daily read units/i.test(rawMessage);
      if (isQuotaOrLimitIssue) {
        setLoginError("LIMIT ISSUE. CONTACT ADMIN");
      } else {
        setLoginError(rawMessage || "Invalid PIN code. Please contact the admin department to get your pin code.");
      }
      setShake(true);
      setPin(''); // Reset on failure
      setTimeout(() => setShake(false), 500);
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleContainerClick = () => {
    if (inputRef.current) {
      inputRef.current.focus();
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col gap-4 justify-center items-center h-screen w-full text-indigo-500 font-sans" style={{ background: 'linear-gradient(160deg, #e8e9f6 0%, #e2e3f2 45%, #d6d8ec 100%)' }}>
        <RefreshCw className="w-8 h-8 animate-spin" />
        <span className="text-xs font-bold tracking-[0.2em] uppercase text-slate-400">Loading System…</span>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full flex flex-col items-center justify-center relative overflow-y-auto font-sans select-none py-10 px-4" style={{ background: 'radial-gradient(760px 520px at 8% 2%, rgba(165,180,252,0.60), transparent 60%), radial-gradient(720px 560px at 96% 8%, rgba(129,140,248,0.48), transparent 62%), radial-gradient(840px 640px at 85% 100%, rgba(199,202,235,0.52), transparent 60%), linear-gradient(160deg, #e8e9f6 0%, #e2e3f2 45%, #d6d8ec 100%)' }}>
      <style>{`
        @keyframes sg-shimmer {
          0% { transform: translateX(-150%) skewX(-15deg); }
          100% { transform: translateX(250%) skewX(-15deg); }
        }
        .sg-shimmer { animation: sg-shimmer 2.8s infinite ease-in-out; }
        @keyframes sg-float {
          0%, 100% { transform: translateY(0); }
          50% { transform: translateY(-7px); }
        }
        .sg-float { animation: sg-float 7s ease-in-out infinite; }
        /* Convex bubble sheen that sits on top of glass surfaces */
        .sg-bubble-sheen::before {
          content: '';
          position: absolute;
          inset: 0;
          border-radius: inherit;
          pointer-events: none;
          background:
            radial-gradient(130% 80% at 50% -12%, rgba(255,255,255,0.95) 0%, rgba(255,255,255,0.35) 22%, rgba(255,255,255,0) 46%),
            radial-gradient(90% 55% at 50% 118%, rgba(129,140,248,0.22) 0%, rgba(129,140,248,0) 55%);
          mix-blend-mode: screen;
        }
        /* Tiny specular hotspot — the glass "catch light" */
        .sg-hotspot::after {
          content: '';
          position: absolute;
          top: 7%;
          left: 14%;
          width: 34%;
          height: 20%;
          border-radius: 50%;
          pointer-events: none;
          background: radial-gradient(closest-side, rgba(255,255,255,0.95), rgba(255,255,255,0) 70%);
          filter: blur(2px);
        }
      `}</style>

      {/* Success flash overlay */}
      <AnimatePresence>
        {isSuccess && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[99999] bg-white pointer-events-none"
            transition={{ duration: 0.4, ease: 'easeOut' }}
          />
        )}
      </AnimatePresence>

      {/* Background: soft daylight honeycomb + gentle colour glows */}
      <div className="absolute inset-0 pointer-events-none overflow-hidden">
        <div
          className="absolute inset-0 opacity-[0.45]"
          style={{
            backgroundImage:
              "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='28' height='49' viewBox='0 0 28 49'%3E%3Cg fill='%23a5b4fc' fill-opacity='0.5' fill-rule='evenodd'%3E%3Cpath d='M13.99 9.25l13 7.5v15l-13 7.5L1 31.75v-15l12.99-7.5zM3 17.9v12.7l10.99 6.34 11-6.35V17.9l-11-6.34L3 17.9zM0 15l12.98-7.5V0h-2v6.35L0 12.69v2.3zm0 18.5L12.98 41v8h-2v-6.85L0 35.81v-2.3zM15 0v7.5L27.99 15H28v-2.31h-.01L17 6.35V0h-2zm0 49v-8l12.99-7.5H28v2.31h-.01L17 42.15V49h-2z'/%3E%3C/g%3E%3C/svg%3E\")",
            backgroundSize: '44px 77px',
          }}
        />
        <motion.div
          animate={{ x: [0, 40, -20, 0], y: [0, -40, 30, 0] }}
          transition={{ duration: 16, repeat: Infinity, ease: 'easeInOut' }}
          className="absolute top-[12%] left-[8%] w-[380px] h-[380px] bg-indigo-400/10 rounded-full blur-[130px]"
        />
        <motion.div
          animate={{ x: [0, -30, 40, 0], y: [0, 40, -30, 0] }}
          transition={{ duration: 19, repeat: Infinity, ease: 'easeInOut', delay: 2 }}
          className="absolute bottom-[8%] right-[8%] w-[420px] h-[420px] bg-violet-600/10 rounded-full blur-[150px]"
        />
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[620px] h-[620px] bg-indigo-500/[0.07] blur-[140px] rounded-full" />
        {/* Faint brand monogram watermark */}
        <img
          src="/sanken-gen-mark.png"
          alt=""
          aria-hidden="true"
          draggable={false}
          className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[80%] max-w-[580px] opacity-[0.13]"
          style={{ filter: 'brightness(0) saturate(100%) invert(55%) sepia(40%) saturate(1400%) hue-rotate(215deg)' }}
        />
      </div>

      {/* Card */}
      <div className="w-full max-w-[420px] z-10 relative">
        <motion.div
          animate={shake ? { x: [-10, 10, -8, 8, -5, 5, 0] } : {}}
          transition={{ duration: 0.5 }}
          className="sg-float sg-bubble-sheen w-full rounded-[34px] sm:rounded-[40px] p-6 min-[410px]:p-9 relative overflow-hidden backdrop-blur-2xl backdrop-saturate-200"
          style={{
            border: '1.5px solid transparent',
            background:
              'radial-gradient(150% 120% at 50% -20%, rgba(255,255,255,0.80) 0%, rgba(255,255,255,0.52) 34%, rgba(237,238,249,0.42) 66%, rgba(214,216,236,0.50) 100%) padding-box, ' +
              'linear-gradient(140deg, rgba(255,255,255,1) 0%, rgba(255,255,255,0.45) 20%, rgba(255,255,255,0.1) 46%, rgba(255,255,255,0) 58%, rgba(129,140,248,0.55) 82%, rgba(255,255,255,0.95) 100%) border-box',
            boxShadow:
              // top-inner highlight (light coming from above) + deep bottom self-shadow => convex ball
              'inset 0 3px 2px rgba(255,255,255,1), inset 0 26px 40px rgba(255,255,255,0.75), inset 0 -34px 54px rgba(99,102,241,0.30), inset 0 -3px 3px rgba(255,255,255,0.65), inset 14px 0 36px rgba(255,255,255,0.28), inset -14px 0 36px rgba(129,140,248,0.20), ' +
              // drop shadow + colored ground glow to make the bubble float
              '0 44px 80px rgba(49,46,129,0.30), 0 18px 34px rgba(49,46,129,0.18), 0 2px 6px rgba(49,46,129,0.12)',
          }}
        >
          {/* Convex rim refraction — thin bright ring hugging the edge */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-[inherit]"
            style={{
              boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.65), inset 0 0 22px 2px rgba(255,255,255,0.45)',
            }}
          />
          {/* Cave-glass diagonal gloss streak */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-[inherit]"
            style={{
              background:
                'linear-gradient(135deg, rgba(255,255,255,0.40) 0%, rgba(255,255,255,0.08) 30%, rgba(255,255,255,0) 50%)',
            }}
          />
          {/* Upper glass dome highlight — the big soft reflection of a bubble */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-[22%] left-[6%] right-[6%] h-[55%] rounded-[50%]"
            style={{
              background:
                'radial-gradient(60% 100% at 50% 100%, rgba(255,255,255,0.85) 0%, rgba(255,255,255,0.30) 40%, rgba(255,255,255,0) 72%)',
              filter: 'blur(4px)',
            }}
          />
          {/* Top accent line */}
          <div className="absolute top-0 left-0 right-0 h-[3px] bg-gradient-to-r from-transparent via-indigo-400 to-transparent z-10" />

          <form onSubmit={handlePinLogin} className="flex flex-col gap-6 relative z-10">
            {/* Brand header */}
            <div className="flex flex-col items-center text-center">
              <div
                className="sg-bubble-sheen relative rounded-[22px] bg-white px-5 py-3.5 overflow-hidden"
                style={{
                  boxShadow:
                    'inset 0 2px 2px rgba(255,255,255,1), inset 0 -8px 16px rgba(120,145,190,0.18), 0 14px 30px rgba(60,90,150,0.28), 0 4px 10px rgba(60,90,150,0.18)',
                }}
              >
                <img
                  src="/sanken-gen-logo.png"
                  alt="Sanken Gen"
                  className="h-11 min-[400px]:h-14 w-auto object-contain"
                  draggable={false}
                />
              </div>
              <p className="text-[10px] min-[410px]:text-[11px] tracking-[0.26em] font-bold uppercase text-indigo-400/90 mt-5">
                Vehicle Tracking &amp; Dispatch System
              </p>
            </div>

            {/* Error banner */}
            <AnimatePresence>
              {loginError && (
                <motion.div
                  initial={{ opacity: 0, y: -8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  className="p-3.5 text-xs rounded-xl text-center font-semibold border border-red-300 text-red-700 bg-red-50/80 backdrop-blur-sm"
                >
                  {loginError}
                </motion.div>
              )}
            </AnimatePresence>

            {/* PIN entry */}
            <div className="space-y-3.5">
              <div className="text-center text-[11px] font-bold tracking-[0.22em] uppercase text-slate-400">
                Enter 6-digit PIN
              </div>

              <div
                onClick={handleContainerClick}
                className={`sg-bubble-sheen relative rounded-[22px] px-7 py-5 flex justify-between items-center w-full max-w-[300px] mx-auto cursor-text transition-all duration-300 backdrop-blur-xl border overflow-hidden ${
                  isFocused ? 'border-indigo-400/90' : 'border-white/80'
                }`}
                style={{
                  background:
                    'radial-gradient(130% 130% at 50% -30%, rgba(255,255,255,0.92) 0%, rgba(255,255,255,0.55) 45%, rgba(234,235,249,0.60) 100%)',
                  boxShadow: isFocused
                    ? 'inset 0 2px 2px rgba(255,255,255,1), inset 0 -10px 20px rgba(99,102,241,0.26), inset 0 10px 18px rgba(255,255,255,0.7), 0 0 0 3px rgba(129,140,248,0.28), 0 8px 18px rgba(49,46,129,0.18)'
                    : 'inset 0 2px 2px rgba(255,255,255,1), inset 0 -10px 20px rgba(99,102,241,0.22), inset 0 10px 18px rgba(255,255,255,0.7), 0 8px 18px rgba(49,46,129,0.14)',
                }}
              >
                {Array.from({ length: 6 }).map((_, i) => {
                  const hasDigit = pin.length > i;
                  const isNext = pin.length === i && isFocused;
                  return (
                    <div
                      key={i}
                      className={`relative w-4 h-4 rounded-full transition-all duration-200 ${
                        hasDigit
                          ? 'sg-hotspot'
                          : isNext
                            ? 'border-2 border-indigo-500'
                            : 'border-2 border-slate-400/50'
                      }`}
                      style={
                        hasDigit
                          ? {
                              background:
                                'radial-gradient(120% 120% at 35% 25%, #c7d2fe 0%, #818cf8 42%, #4f46e5 100%)',
                              boxShadow:
                                'inset 0 -1.5px 2px rgba(30,27,75,0.55), inset 0 1.5px 1px rgba(255,255,255,0.9), 0 2px 5px rgba(79,70,229,0.55), 0 0 10px rgba(129,140,248,0.45)',
                            }
                          : undefined
                      }
                    />
                  );
                })}

                <input
                  ref={inputRef}
                  type="password"
                  pattern="\d*"
                  inputMode="numeric"
                  maxLength={6}
                  value={pin}
                  onChange={(e) => {
                    const val = e.target.value.replace(/\D/g, '');
                    if (val.length <= 6) setPin(val);
                  }}
                  onFocus={() => setIsFocused(true)}
                  onBlur={() => setIsFocused(false)}
                  className="absolute inset-0 w-full h-full opacity-0 cursor-text"
                  disabled={isLoggingIn}
                  autoComplete="one-time-code"
                  autoFocus
                />
              </div>
            </div>

            {/* Secure auth note */}
            <div className="flex items-center justify-center gap-2 text-[10px] font-bold tracking-[0.2em] text-slate-500 uppercase">
              <ShieldCheck className="w-4 h-4 text-indigo-500 stroke-[2]" />
              <span>Secure Authentication</span>
            </div>

            {/* Submit */}
            <motion.button
              whileHover={{ scale: 1.012 }}
              whileTap={{ scale: 0.985 }}
              type="submit"
              disabled={isLoggingIn || pin.length < 6}
              className="sg-bubble-sheen relative w-full py-4 px-6 rounded-full font-bold text-sm uppercase tracking-[0.14em] text-white transition-all duration-300 flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed group overflow-hidden whitespace-nowrap border border-indigo-200/60"
              style={{
                background:
                  'radial-gradient(circle at 30% 20%, #a5b4fc 0%, #818cf8 35%, #6366f1 70%, #4f46e5 100%)',
                boxShadow:
                  'inset 0 2px 1px rgba(255,255,255,0.75), inset 0 -8px 16px rgba(49,46,129,0.45), inset 0 10px 18px rgba(255,255,255,0.28), 0 14px 30px rgba(79,70,229,0.50), 0 5px 12px rgba(79,70,229,0.32)',
              }}
            >
              {/* Glossy top-half highlight of the pill */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute left-2 right-2 top-1 h-[42%] rounded-full"
                style={{ background: 'linear-gradient(180deg, rgba(255,255,255,0.55), rgba(255,255,255,0))' }}
              />
              <div className="absolute inset-0 w-[50%] h-full bg-gradient-to-r from-transparent via-white/25 to-transparent -skew-x-12 -translate-x-full group-hover:sg-shimmer" />
              {isLoggingIn ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>Authorizing…</span>
                </>
              ) : (
                <>
                  <Lock className="w-4 h-4 stroke-[2.5]" />
                  <span>Authorize Access</span>
                  <ArrowRight className="w-4 h-4 stroke-[2.5] transition-transform group-hover:translate-x-0.5" />
                </>
              )}
            </motion.button>
          </form>

          {/* GPS disclaimer */}
          <div className="mt-6 text-center px-2">
            <p className="text-[11px] font-medium text-slate-400 flex items-center justify-center gap-1.5 leading-relaxed max-w-[325px] mx-auto">
              <span>🔒</span>
              <span>This app does not use your GPS location or any other personal information.</span>
            </p>
          </div>

          {/* Divider + footer */}
          <div className="relative w-full py-4 flex items-center justify-center">
            <div className="absolute left-0 right-0 h-px bg-gradient-to-r from-transparent via-white/10 to-transparent" />
            <div className="absolute w-1.5 h-1.5 rounded-full bg-indigo-500/70" />
          </div>
          <div className="text-center text-[9px] font-bold tracking-[0.2em] text-slate-600 uppercase">
            © {new Date().getFullYear()} Sanken Gen · All Rights Reserved
          </div>
        </motion.div>
      </div>

      <InstallPWA isOpen={isInstallOpen} onClose={() => setIsInstallOpen(false)} />
    </div>
  );
}
