import React, { useEffect, useRef } from 'react';
import './splash.css';

interface SplashScreenProps {
  onComplete: () => void;
}

export const SplashScreen: React.FC<SplashScreenProps> = ({ onComplete }) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const logoRef = useRef<SVGSVGElement>(null);
  const onCompleteRef = useRef(onComplete);

  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  useEffect(() => {
    const stage = stageRef.current;
    const logo = logoRef.current;

    if (!stage || !logo) {
      onCompleteRef.current();
      return;
    }

    let isDisposed = false;
    let rafId = 0;
    let timerFinal: ReturnType<typeof setTimeout> | undefined;
    let timerComplete: ReturnType<typeof setTimeout> | undefined;

    // Trigger scale-down + opacity reveal on next frame so initial large/transparent state renders first
    rafId = requestAnimationFrame(() => {
      if (isDisposed) return;
      stage.classList.add('fill-in');

      timerFinal = setTimeout(() => {
        if (isDisposed) return;
        logo.style.animation = 'logoBreath 2.8s ease-in-out infinite alternate';
        stage.classList.add('final');

        timerComplete = setTimeout(() => {
          if (isDisposed) return;
          onCompleteRef.current();
        }, 1350);
      }, 1000);
    });

    return () => {
      isDisposed = true;
      cancelAnimationFrame(rafId);
      if (timerFinal) clearTimeout(timerFinal);
      if (timerComplete) clearTimeout(timerComplete);
    };
  }, []);

  return (
    <main
      className="splash select-none cursor-pointer"
      onClick={() => onCompleteRef.current()}
      title="Click anywhere to skip splash"
    >
      <div id="stage" ref={stageRef} className="stage">
        <div className="logo-wrap">
          <svg
            id="logo"
            ref={logoRef}
            className="logo"
            viewBox="20 20 160 165"
            aria-label="FX Freeplay logo"
            role="img"
            xmlns="http://www.w3.org/2000/svg"
          >
            <defs>
              <linearGradient id="silver" x1="28" y1="116" x2="173" y2="28" gradientUnits="userSpaceOnUse">
                <stop offset="0" stopColor="#d1ddea" />
                <stop offset=".48" stopColor="#f3f6fa" />
                <stop offset="1" stopColor="#fff" />
              </linearGradient>
              <linearGradient id="silver-light" x1="28" y1="116" x2="173" y2="28" gradientUnits="userSpaceOnUse">
                <stop offset="0" stopColor="#1e293b" />
                <stop offset=".48" stopColor="#334155" />
                <stop offset="1" stopColor="#475569" />
              </linearGradient>
              <linearGradient id="blue" x1="28" y1="171" x2="142" y2="91" gradientUnits="userSpaceOnUse">
                <stop offset="0" stopColor="#2a78c6" />
                <stop offset=".55" stopColor="#3d8fdf" />
                <stop offset="1" stopColor="#63b5fb" />
              </linearGradient>
              <linearGradient id="blue-light" x1="28" y1="171" x2="142" y2="91" gradientUnits="userSpaceOnUse">
                <stop offset="0" stopColor="#1d4ed8" />
                <stop offset=".55" stopColor="#2563eb" />
                <stop offset="1" stopColor="#3b82f6" />
              </linearGradient>
            </defs>

            <path
              className="logo-fill logo-fill-top"
              fill="url(#silver)"
              d="M30 110V70Q30 68 32 66L68 30Q69.5 29 72 29H170L130 70H72Q70 70 69 71L30 110Z"
            />
            <path
              className="logo-fill logo-fill-bottom"
              fill="url(#blue)"
              d="M30 170V130Q30 128 32 126L68 91Q69.5 90 72 90H140L100 130H72Q70 130 69 131L30 170Z"
            />
          </svg>
        </div>

        <section className="word-group" aria-label="FX Freeplay" style={{ marginLeft: '70px' }}>
          <h1 className="wordmark">
            <span className="fx">FX</span> <span className="freeplay">FREEPLAY</span>
          </h1>
          <div className="sub-text">
            <span>EXPLORE</span>
            <i />
            <span>ANALYZE</span>
            <i />
            <span>IMPROVE</span>
          </div>
        </section>
      </div>
    </main>
  );
};
