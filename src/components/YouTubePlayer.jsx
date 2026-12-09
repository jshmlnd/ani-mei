import { useEffect, useRef, useState } from 'react';
import { TextureButton } from '@/components/ui/texture-button';
import { createYouTubeVideo } from '@/lib/youtubeVideo';
import { youtubeErrorMessage } from '@/lib/youtube';

let apiPromise = null;
function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  apiPromise ??= new Promise((resolve, reject) => {
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { previous?.(); resolve(window.YT); };
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.onerror = () => { apiPromise = null; reject(new Error('YouTube could not be loaded')); };
    document.head.appendChild(script);
  });
  return apiPromise;
}

/**
 * YouTube's embedded player for a watch-together room. onVideoReady gets a
 * <video>-like wrapper (see createYouTubeVideo) so the room syncs it like any
 * other player; onVideoChange fires when the playlist moves to another video.
 */
export default function YouTubePlayer({ yt, onVideoReady, onVideoChange, onBack }) {
  const hostRef = useRef(null);
  const [failure, setFailure] = useState(null);
  const callbacks = useRef({ onVideoReady, onVideoChange });
  useEffect(() => { callbacks.current = { onVideoReady, onVideoChange }; });

  useEffect(() => {
    let disposed = false;
    let wrapper = null;
    const target = document.createElement('div');
    hostRef.current.appendChild(target);

    loadYouTubeApi().then((YT) => {
      if (disposed) return;
      const player = new YT.Player(target, {
        width: '100%',
        height: '100%',
        videoId: yt.v || undefined,
        playerVars: {
          autoplay: 1, playsinline: 1, rel: 0, origin: window.location.origin,
          ...(yt.list ? { list: yt.list, listType: 'playlist' } : {}),
        },
        events: {
          onReady: () => {
            wrapper.handleReady();
            wrapper.start();
            callbacks.current.onVideoReady?.(wrapper);
          },
          onStateChange: (e) => {
            wrapper.handleState(e.data);
            if (e.data === 1 || e.data === 5) {
              const now = player.getVideoData?.().video_id;
              if (now && now !== yt.v) callbacks.current.onVideoChange?.(now);
            }
          },
          onPlaybackRateChange: () => wrapper.handleRate(),
          onError: (e) => setFailure(youtubeErrorMessage(e.data)),
        },
      });
      wrapper = createYouTubeVideo(player);
    }).catch((err) => { if (!disposed) setFailure(err.message); });

    return () => {
      disposed = true;
      if (wrapper) {
        wrapper.destroy();
        callbacks.current.onVideoReady?.(null);
      }
    };
  }, [yt.v, yt.list]);

  return (
    <div className="relative w-full aspect-video bg-black border border-[var(--border-subtle)] overflow-hidden">
      <div ref={hostRef} className="absolute inset-0 [&_iframe]:h-full [&_iframe]:w-full" />
      {failure && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[var(--bg-surface)] px-4 text-center">
          <p className="text-sm text-[var(--error)]">{failure}</p>
          <TextureButton variant="secondary" onClick={onBack}>Back to Animei player</TextureButton>
        </div>
      )}
    </div>
  );
}
