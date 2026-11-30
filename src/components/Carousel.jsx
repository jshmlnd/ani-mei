import { useState, useEffect, useRef } from 'react';
import { ChevronLeft, ChevronRight } from '@/components/icons';
import { TextureCard } from '@/components/ui/texture-card';

// Spotlight: a boxed panel, the poster pinned in a dotted bead frame at left,
// details at right, and a bead row as the pager directly under the panel.
// Touch screens can also swipe the panel to change slides.
export default function Carousel({ items, interval = 7000, imageFor, renderContent, aside, className = '' }) {
  const [index, setIndex] = useState(0);
  const touchStart = useRef(null);
  const count = items.length;

  // Restart the timer on every slide change so a swipe or tap is not
  // immediately overridden by the auto-advance.
  useEffect(() => {
    if (count <= 1) return;
    const t = setInterval(() => setIndex((i) => (i + 1) % count), interval);
    return () => clearInterval(t);
  }, [count, interval, index]);

  if (!count) return null;
  const current = items[index];
  const key = current.id ?? current.slug ?? index;
  const poster = imageFor
    ? imageFor(current, index)
    : current.coverImage?.extraLarge || current.coverImage?.large || current.poster || current.image || current.bannerImage;

  const go = (step) => setIndex((i) => (i + step + count) % count);
  const onTouchStart = (e) => {
    const t = e.touches[0];
    touchStart.current = { x: t.clientX, y: t.clientY };
  };
  const onTouchEnd = (e) => {
    const s = touchStart.current;
    touchStart.current = null;
    if (!s || count <= 1) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - s.x;
    // A clear horizontal swipe only; vertical drags keep scrolling the page.
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(t.clientY - s.y) * 1.5) go(dx < 0 ? 1 : -1);
  };

  const pagerButton = 'w-11 h-11 hidden sm:flex items-center justify-center bg-[var(--r2)] border-2 border-[var(--r0)] text-[var(--r6)] hover:text-[var(--r0)] hover:bg-[var(--accent)] transition-colors duration-100';

  return (
    <section className={`max-w-7xl mx-auto px-4 sm:px-6 pt-4 ${className}`} aria-roledescription="carousel">
      <div className={aside ? 'grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start' : ''}>
        <div className="min-w-0">
          {/* pan-y: horizontal drags belong to the carousel, not browser back/forward. */}
          <TextureCard className="touch-pan-y" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
            {/* Phones stack the poster above the text so the copy gets the full width. */}
            <div className="grid grid-cols-1 sm:grid-cols-[180px_minmax(0,1fr)] md:grid-cols-[220px_minmax(0,1fr)] gap-4 sm:gap-8 p-4 sm:p-6 md:p-8">
              <div className="w-32 sm:w-auto self-start aspect-[3/4] border-4 border-dotted border-[var(--accent)] bg-[var(--r1)] overflow-hidden">
                {poster && (
                  <img
                    key={key}
                    src={poster}
                    alt=""
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover animate-fade-in"
                  />
                )}
              </div>
              <div className="min-w-0 flex flex-col justify-center" key={key}>
                {renderContent(current)}
              </div>
            </div>
          </TextureCard>

          {count > 1 && (
            <div className="mt-3 flex items-center justify-center sm:justify-between gap-3">
              <button onClick={() => go(-1)} aria-label="Previous slide" className={pagerButton}>
                <ChevronLeft className="w-5 h-5" />
              </button>
              <div className="flex flex-wrap items-center justify-center">
                {items.map((_, i) => (
                  <button
                    key={i}
                    onClick={() => setIndex(i)}
                    aria-label={`Go to slide ${i + 1}`}
                    aria-current={i === index ? 'true' : undefined}
                    className="bead-peg tap-compact px-1.5 py-1.5"
                  >
                    <span className={`bead ${i === index ? 'bead-lit' : 'bead-hollow'}`} />
                  </button>
                ))}
              </div>
              <button onClick={() => go(1)} aria-label="Next slide" className={pagerButton}>
                <ChevronRight className="w-5 h-5" />
              </button>
            </div>
          )}
        </div>
        {aside}
      </div>
    </section>
  );
}
