import { recordEpisode, progressFor } from '@/lib/progress';
import ScoreBead from '../components/ScoreBead';
import { GradientHeading } from '@/components/ui/gradient-heading';
import { TextureButton } from '@/components/ui/texture-button';
import { TextureCard } from '@/components/ui/texture-card';
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { useWatchTogether } from '@/lib/useWatchTogether';
import { makeRoomId } from '@/lib/together';
import { parseYouTubeLink, validYt } from '@/lib/youtube';
import {
  getAnimeById,
  getDisplayTitle,
  getEpisodeCount,
  getTryEmbedStream,
  resolveAniListId,
} from '../api/apiService';
import { stripHtml, formatDate } from '../utils/helpers';
import VideoPlayer from '../components/VideoPlayer';
import YouTubePlayer from '../components/YouTubePlayer';
import EpisodeSelector from '../components/EpisodeSelector';
import ServerSelector from '../components/ServerSelector';
import LoadingSpinner from '../components/LoadingSpinner';
import { AlertCircle, AlertTriangle, CircleOff, ChevronLeft, ChevronRight } from '@/components/icons';

export default function Watch() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [anime, setAnime] = useState(null);
  const [episode, setEpisode] = useState(1);
  const [track, setTrack] = useState('sub');
  const [providers, setProviders] = useState([]);
  const [providerId, setProviderId] = useState(null);
  const [qualityIndex, setQualityIndex] = useState(0);
  const [streamLoading, setStreamLoading] = useState(false);
  const [streamError, setStreamError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [showFullDesc, setShowFullDesc] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const room = searchParams.get('room');
  const [videoEl, setVideoEl] = useState(null);
  const [linkCopied, setLinkCopied] = useState(false);
  const [ytInput, setYtInput] = useState('');
  const [ytInputError, setYtInputError] = useState(false);
  // The room can watch a YouTube video instead of the Animei stream; it lives in the URL.
  const yt = useMemo(
    () => (room ? validYt({ v: searchParams.get('yt'), list: searchParams.get('list') }) : null),
    [room, searchParams],
  );
  const setYt = (next) => setSearchParams((p) => {
    const q = new URLSearchParams(p);
    q.delete('yt');
    q.delete('list');
    if (next?.v) q.set('yt', next.v);
    if (next?.list) q.set('list', next.list);
    return q;
  }, { replace: true });

  // ---- Anime details ----
  useEffect(() => {
    let cancelled = false;
    const fetchAnime = async () => {
      try {
        setLoading(true);
        setError(null);
        // ?ep=N resumes a show from the Continue row
        setEpisode(Math.max(1, parseInt(new URLSearchParams(window.location.search).get('ep'), 10) || 1));
        setTrack('sub');
        setStreamError(null);
        // Don't show the previous anime's stream while this one loads.
        setProviders([]);
        setProviderId(null);
        setQualityIndex(0);
        const data = await getAnimeById(id);
        if (!cancelled) setAnime(data);
      } catch {
        if (!cancelled) setError('Failed to load anime details');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    if (id) fetchAnime();
    return () => { cancelled = true; };
  }, [id]);

  // Remember which episodes were opened, for the bead strips and Continue row.
  useEffect(() => {
    if (!anime) return;
    recordEpisode(id, {
      episode,
      total: getEpisodeCount(anime),
      title: getDisplayTitle(anime),
      poster: anime.coverImage?.large || anime.poster,
    });
  }, [anime, episode, id]);
  const seenEpisodes = useMemo(
    () => [...new Set([...(progressFor(id)?.seen || []), episode])],
    [id, episode]
  );

  const totalEpisodes = anime ? getEpisodeCount(anime) : 0;

  // Effective track
  const effectiveTrack = track === 'dub' ? 'dub' : 'sub';

  // ServerSelector adapter
  const servers = useMemo(() => ({
    sub: [{ id: 'sub', linkId: 'sub', name: 'TryEmbed', type: 'sub', track: 'sub' }],
    dub: [{ id: 'dub', linkId: 'dub', name: 'TryEmbed', type: 'dub', track: 'dub' }],
  }), []);
  const selectedServer = servers[effectiveTrack]?.[0] || null;

  // ---- Selected stream (derived from the provider list) ----
  const provider = providers.find((p) => p.id === providerId) || providers[0] || null;
  const qualities = provider?.streams || [];
  const selectedStream = qualities[qualityIndex] || qualities[0] || null;
  const stream = selectedStream
    ? { m3u8: selectedStream.proxyUrl, subtitles: provider.captions, intro: null, outro: null }
    : null;

  // ---- Watch together ----
  const together = useWatchTogether({
    room,
    media: { animeId: id, episode, track: effectiveTrack, yt },
    video: videoEl,
    onRemoteMedia: (m) => {
      const next = validYt(m.yt);
      if (m.yt && !next) return; // a YouTube video we can't trust: ignore it
      if (String(m.animeId) !== String(id)) {
        const q = new URLSearchParams({ ep: String(m.episode), room });
        if (next?.v) q.set('yt', next.v);
        if (next?.list) q.set('list', next.list);
        navigate(`/anime/${m.animeId}?${q}`, { replace: true }); // Back must not drag the room away
        return;
      }
      if (next) { setYt(next); return; }
      if (yt) setYt(null);
      setEpisode(m.episode);
      setTrack(m.track);
    },
  });
  const roomUrl = (r) => {
    const q = new URLSearchParams({ ep: String(episode), room: r });
    if (yt?.v) q.set('yt', yt.v);
    if (yt?.list) q.set('list', yt.list);
    return `${window.location.origin}/anime/${id}?${q}`;
  };
  const submitYt = (e) => {
    e.preventDefault();
    const next = parseYouTubeLink(ytInput);
    setYtInputError(!next);
    if (!next) return;
    setYt(next);
    setYtInput('');
  };
  const copyRoomLink = async (r) => {
    try {
      await navigator.clipboard.writeText(roomUrl(r));
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2000);
    } catch { /* clipboard blocked; the link is still in the address bar */ }
  };
  const startTogether = async () => {
    const r = makeRoomId();
    setSearchParams({ ep: String(episode), room: r }, { replace: true });
    if (navigator.share) {
      try { await navigator.share({ title: 'Watch with me on Animei', url: roomUrl(r) }); return; }
      catch (e) { if (e?.name === 'AbortError') return; }
    }
    copyRoomLink(r);
  };

  // ---- Stream ----
  // Only the latest request may land: switching 8 -> 2 while 8 is still
  // loading must not let 8's slower response overwrite episode 2.
  const streamReqRef = useRef(0);
  const anilistIdRef = useRef({ key: null, id: null });
  const fetchStream = useCallback(async ({ fresh = false, server = null } = {}) => {
    const req = ++streamReqRef.current;
    setStreamLoading(true);
    setStreamError(null);
    setProviders([]);
    setQualityIndex(0);
    setProviderId(server);
    try {
      if (anilistIdRef.current.key !== anime.id) {
        anilistIdRef.current = { key: anime.id, id: await resolveAniListId(anime) };
      }
      const anilistId = anilistIdRef.current.id;
      let lastError = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const list = await getTryEmbedStream({
            anilistId,
            episode,
            audio: effectiveTrack,
            server,
            fresh: attempt === 0 ? fresh : true,
          });
          if (req === streamReqRef.current) {
            setProviders(list);
            setProviderId((current) => {
              if (server && list.some((p) => p.id === server)) return server;
              if (list.some((p) => p.id === current)) return current;
              return list[0]?.id ?? null;
            });
          }
          return;
        } catch (e) {
          lastError = e;
          // Superseded while this attempt was in flight: don't retry.
          if (req !== streamReqRef.current) return;
        }
      }
      throw lastError;
    } catch (e) {
      if (req === streamReqRef.current) setStreamError(e?.message || 'Failed to load stream — try another server or episode');
    } finally {
      if (req === streamReqRef.current) setStreamLoading(false);
    }
  }, [anime, episode, effectiveTrack]);

  // Stable across renders: VideoPlayer re-initialises HLS whenever this changes.
  const handleStreamRefresh = useCallback(
    () => fetchStream({ fresh: true, server: provider?.id || null }),
    [fetchStream, provider?.id],
  );

  useEffect(() => {
    if (!anime) return;
    const timer = setTimeout(fetchStream, 0);
    return () => clearTimeout(timer);
  }, [anime, episode, effectiveTrack, fetchStream]);

  const handleProviderSelect = (p) => {
    setProviderId(p.id);
    setQualityIndex(0);
  };

  const handleQualitySelect = (i) => {
    setQualityIndex(i);
  };

  const handleEpisodeChange = (ep) => {
    const max = Math.max(1, totalEpisodes || 1);
    const clamped = Math.min(Math.max(1, ep), max);
    if (clamped === episode) return;
    setEpisode(clamped);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Previous / Next — prefer catalog order when episodesList exists
  // so gaps in numbering can't land on a missing episode.
  const currentEpIndex = Array.isArray(anime?.episodesList)
    ? anime.episodesList.findIndex((e) => e.number === episode)
    : -1;
  const hasPrevEpisode = currentEpIndex >= 0 ? currentEpIndex > 0 : episode > 1;
  const hasNextEpisode = currentEpIndex >= 0
    ? currentEpIndex < anime.episodesList.length - 1
    : episode < totalEpisodes;

  const goToPrevEpisode = () => {
    if (!hasPrevEpisode) return;
    if (currentEpIndex >= 0) {
      handleEpisodeChange(anime.episodesList[currentEpIndex - 1].number);
    } else {
      handleEpisodeChange(episode - 1);
    }
  };

  const goToNextEpisode = () => {
    if (!hasNextEpisode) return;
    if (currentEpIndex >= 0) {
      handleEpisodeChange(anime.episodesList[currentEpIndex + 1].number);
    } else {
      handleEpisodeChange(episode + 1);
    }
  };

  if (loading) return <LoadingSpinner />;
  if (error) return (
    <div className="flex flex-col items-center justify-center py-32 gap-4">
      <AlertCircle className="w-16 h-16 text-[var(--text-muted)]" />
      <p className="text-lg text-[var(--text-secondary)]">{error}</p>
      <button
        className="px-6 py-2.5 bg-[var(--accent)] hover:bg-[var(--accent-deep)] text-[var(--r0)] text-sm transition-all duration-300"
        onClick={() => navigate('/')}
      >
        Go Home
      </button>
    </div>
  );
  if (!anime) return null;

  const title = getDisplayTitle(anime);
  const description = stripHtml(anime.description || anime.synopsis || '');
  const relations = anime.relations?.edges?.filter(
    (e) => e.relationType === 'SEQUEL' || e.relationType === 'PREQUEL' || e.relationType === 'RELATED'
  ) || [];
  const hasStream = !!(stream?.m3u8);

  return (
    <div className="min-h-screen bg-[var(--bg-deep)]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 pt-20 pb-6">
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_340px] gap-6">
          <div className="space-y-5">
            {/* Video Player */}
            {yt ? (
              <YouTubePlayer
                key={`${yt.v}:${yt.list}`}
                yt={yt}
                onVideoReady={setVideoEl}
                onVideoChange={(v) => setYt({ ...yt, v })}
                onBack={() => setYt(null)}
              />
            ) : streamLoading ? (
              <div className="w-full aspect-video bg-[var(--bg-surface)] flex items-center justify-center border border-[var(--border-subtle)]">
                <div className="text-center">
                  <div className="flex justify-center items-end gap-1.5 h-5" aria-hidden="true">{[0, 1, 2, 3].map((i) => <span key={i} className="bead bead-drop" style={{ animationDelay: `${i * 0.16}s` }} />)}</div>
                  <p className="text-sm text-[var(--text-muted)] mt-3">Loading stream...</p>
                </div>
              </div>
            ) : streamError ? (
              <div className="w-full aspect-video bg-[var(--bg-surface)] flex items-center justify-center border border-[var(--border-subtle)]">
                <div className="text-center px-4">
                  <AlertTriangle className="w-14 h-14 mx-auto text-[var(--error)] mb-3" />
                  <p className="text-sm text-[var(--error)]">{streamError}</p>
                  <p className="text-xs text-[var(--text-muted)] mt-1">Try a different track or episode</p>
                </div>
              </div>
            ) : !hasStream ? (
              <div className="w-full aspect-video bg-[var(--bg-surface)] flex items-center justify-center border border-[var(--border-subtle)]">
                <div className="text-center px-4">
                  <CircleOff className="w-14 h-14 mx-auto text-[var(--error)] mb-3" />
                  <p className="text-sm text-[var(--error)]">Stream unavailable for this episode</p>
                  <p className="text-xs text-[var(--text-muted)] mt-1">Try selecting a different episode</p>
                </div>
              </div>
            ) : (
              <div className="overflow-hidden border border-[var(--border-subtle)]">
                <VideoPlayer
                  key={`${anime.id}-${episode}-${effectiveTrack}-${provider?.id || 'none'}-${qualityIndex}`}
                  src={stream.m3u8}
                  extSubtitles={stream.subtitles}
                  poster={anime.bannerImage || anime.coverImage?.large || anime.poster}
                  title={`${title} - Episode ${episode}`}
                  onStreamRefresh={handleStreamRefresh}
                  audioTrack={effectiveTrack}
                  onVideoReady={setVideoEl}
                />
              </div>
            )}

            {/* Watch together */}
            {room ? (
              <button
                type="button"
                onClick={() => copyRoomLink(room)}
                className="mt-3 w-full text-left text-sm text-[var(--accent)] hover:text-[var(--accent-deep)] transition-colors"
                aria-live="polite"
              >
                {linkCopied
                  ? 'Link copied'
                  : together.blocked
                    ? 'Tap play to catch up'
                    : together.peers < 2
                      ? 'Together · waiting for the other person'
                      : 'Together · both here'}
              </button>
            ) : (
              <TextureButton variant="secondary" className="mt-3 w-full" onClick={startTogether}>
                {linkCopied ? 'Link copied' : 'Watch together'}
              </TextureButton>
            )}

            {room && (
              <form onSubmit={submitYt} className="mt-3 flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={ytInput}
                  onChange={(e) => { setYtInput(e.target.value); setYtInputError(false); }}
                  placeholder="Paste a YouTube video or playlist link"
                  aria-label="YouTube link"
                  className="min-w-0 flex-1 bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                />
                <TextureButton type="submit" variant="secondary">Watch on YouTube</TextureButton>
                {yt && <TextureButton type="button" variant="secondary" onClick={() => setYt(null)}>Back to Animei player</TextureButton>}
                {ytInputError && <p className="w-full text-xs text-[var(--error)]">That doesn't look like a YouTube link</p>}
              </form>
            )}

            {/* Episode Navigation */}
            <div className="grid grid-cols-2 gap-3 mt-3">
              <TextureButton
                variant="secondary"
                disabled={!hasPrevEpisode}
                onClick={goToPrevEpisode}
              >
                <ChevronLeft className="w-4 h-4" /> Previous Episode
              </TextureButton>
              <TextureButton
                variant="accent"
                disabled={!hasNextEpisode}
                onClick={goToNextEpisode}
              >
                Next Episode <ChevronRight className="w-4 h-4" />
              </TextureButton>
            </div>

            {/* Server Selector */}
            <TextureCard><div className="p-5">
              <ServerSelector
                servers={servers}
                selected={selectedServer}
                onSelect={(srv) => {
                  if (srv?.track) setTrack(srv.track);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                loading={false}
                error={null}
                providers={providers.map((p) => ({ id: p.id, name: p.name, type: p.type }))}
                selectedProviderId={provider?.id || null}
                onProviderSelect={handleProviderSelect}
                qualities={qualities.map((s, i) => ({ index: i, label: s.quality || (s.height ? `${s.height}p` : `Stream ${i + 1}`) }))}
                selectedQualityIndex={qualityIndex}
                onQualitySelect={handleQualitySelect}
              />
              {anime.aniId && (
                <p className="mt-3 text-xs text-[var(--text-muted)] truncate">
                  AniList #{anime.aniId}{anime.malId ? ` · MAL #${anime.malId}` : ''}
                </p>
              )}
            </div></TextureCard>

            {/* Episode Info */}
            <TextureCard><div className="p-5">
              <GradientHeading as="h1" variant="animei" size="xs" className="leading-tight">{title}</GradientHeading>
              {anime.title?.romaji && anime.title?.romaji !== title && (
                <p className="text-sm text-[var(--accent)] mt-1">{anime.title.romaji}</p>
              )}

              <div className="flex flex-wrap gap-1.5 mt-3">
                {anime.genres?.map((genre) => {
                  const g = typeof genre === 'string' ? genre : genre?.name;
                  return (
                    <span key={g} className="px-3 py-1 text-xs bg-[var(--r3)] text-[var(--accent)] border border-[var(--r4)]">
                      {g}
                    </span>
                  );
                })}
              </div>

              {relations.length > 0 && (
                <div className="mt-4 p-3 border border-[var(--r4)]">
                  <p className="text-xs text-[var(--text-muted)] mb-2 uppercase tracking-wider">Related</p>
                  <div className="flex flex-wrap gap-2">
                    {relations.map((rel) => (
                      <button
                        key={rel.node.id}
                        className="px-3 py-1 text-xs text-[var(--accent)] hover:bg-[var(--r3)] border border-[var(--r4)] transition-all duration-200"
                        onClick={() => navigate(`/anime/ani-${rel.node.id}`)}
                      >
                        {rel.relationType}: {rel.node.title?.english || rel.node.title?.romaji}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div></TextureCard>

            {/* Episode Selector */}
            <TextureCard><div className="p-5">
              <h3 className="text-[var(--r7)] mb-3 text-sm uppercase tracking-wider tabular">Episode {episode} of {totalEpisodes}</h3>
              <EpisodeSelector
                totalEpisodes={totalEpisodes}
                currentEpisode={episode}
                seen={seenEpisodes}
                onEpisodeChange={handleEpisodeChange}
              />
            </div></TextureCard>

            {/* Synopsis */}
            <TextureCard><div className="p-5">
              <h3 className="text-[var(--r7)] mb-3 text-sm uppercase tracking-wider">Synopsis</h3>
              <p className={`text-sm text-[var(--text-secondary)] leading-relaxed ${!showFullDesc ? 'line-clamp-4' : ''}`}>
                {description}
              </p>
              {description.length > 300 && (
                <button
                  className="mt-2 text-xs text-[var(--accent)] cursor-pointer hover:text-[var(--r7)] transition-colors duration-200"
                  onClick={() => setShowFullDesc(!showFullDesc)}
                >
                  {showFullDesc ? 'Show less' : 'Read more'}
                </button>
              )}
            </div></TextureCard>
          </div>

          {/* Sidebar */}
          <div className="space-y-4">
            <TextureCard className="top-20"><div className="p-5">
              <h3 className="text-[var(--r7)] mb-4 text-sm uppercase tracking-wider">Anime Details</h3>
              <div className="space-y-4">
                {(anime.coverImage?.large || anime.poster) && (
                  <div className="relative overflow-hidden">
                    <img
                      src={anime.coverImage?.large || anime.poster}
                      alt={title}
                      className="w-full aspect-[3/4] object-cover"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-[var(--r0)] to-transparent" />
                  </div>
                )}
                <div className="space-y-2.5 text-sm">
                  {(anime.format || anime.type) && (
                    <div className="flex justify-between">
                      <span className="text-[var(--text-muted)]">Format</span>
                      <span className="text-[var(--text-secondary)]">{String(anime.format || anime.type).replace('_', ' ')}</span>
                    </div>
                  )}
                  {anime.status && (
                    <div className="flex justify-between">
                      <span className="text-[var(--text-muted)]">Status</span>
                      <span className="text-[var(--text-secondary)]">{anime.status}</span>
                    </div>
                  )}
                  {totalEpisodes > 0 && (
                    <div className="flex justify-between">
                      <span className="text-[var(--text-muted)]">Episodes</span>
                      <span className="text-[var(--text-secondary)]">{totalEpisodes}</span>
                    </div>
                  )}
                  {anime.season && anime.seasonYear && (
                    <div className="flex justify-between">
                      <span className="text-[var(--text-muted)]">Season</span>
                      <span className="text-[var(--text-secondary)]">{anime.season.charAt(0) + anime.season.slice(1).toLowerCase()} {anime.seasonYear}</span>
                    </div>
                  )}
                  {anime.startDate?.year && (
                    <div className="flex justify-between">
                      <span className="text-[var(--text-muted)]">Aired</span>
                      <span className="text-[var(--text-secondary)]">{formatDate(anime.startDate)}</span>
                    </div>
                  )}
                  {anime.averageScore && (
                    <div className="flex justify-between">
                      <span className="text-[var(--text-muted)]">Score</span>
                      <ScoreBead score={anime.averageScore} className="text-[var(--r7)]" />
                    </div>
                  )}
                  {anime.studios?.nodes?.[0] && (
                    <div className="flex justify-between">
                      <span className="text-[var(--text-muted)]">Studio</span>
                      <span className="text-[var(--text-secondary)]">{anime.studios.nodes[0].name}</span>
                    </div>
                  )}
                </div>
              </div>

              {anime.characters?.nodes?.length > 0 && (
                <div className="mt-5 pt-5 border-t border-[var(--border-subtle)]">
                  <h4 className="text-sm text-[var(--r7)] mb-3 uppercase tracking-wider">Characters</h4>
                  <div className="space-y-2.5">
                    {anime.characters.nodes.map((char, idx) => (
                      <div key={idx} className="flex items-center gap-2.5 p-2 transition-colors duration-200">
                        <img
                          src={char.image?.large}
                          alt={char.name?.full}
                          className="w-9 h-9 object-cover ring-2 ring-[var(--accent)]"
                          loading="lazy"
                        />
                        <div className="flex-1 min-w-0">
                          <p className="text-xs text-[var(--r7)] truncate">{char.name?.full}</p>
                          <p className="text-xs text-[var(--text-muted)] uppercase tracking-wider">Main</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div></TextureCard>
          </div>
        </div>
      </div>
    </div>
  );
}
