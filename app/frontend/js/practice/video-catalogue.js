(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LinglishPracticeVideos = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const listPath = '/video-resources?lite=1';

  function captionRows(value) {
    const rows = [];
    if (!Array.isArray(value)) return rows;
    value.forEach((segment, index) => {
      if (segment && typeof segment === 'object' && !Array.isArray(segment)) {
        rows.push({ ...segment, index: segment.index ?? index });
      }
    });
    return rows;
  }

  function create({ getToken, anonymous = false, send = (...args) => fetch(...args) }) {
    const canLoad = () => anonymous || Boolean(getToken());

    async function read(path) {
      const token = anonymous ? null : getToken();
      if (!token && !anonymous) return null;
      const options = token ? { headers: { Authorization: 'Bearer ' + token } } : { credentials: 'omit' };
      try {
        const response = await send(path, options);
        if (!response.ok || !canLoad()) return null;
        const data = await response.json();
        return canLoad() ? data : null;
      } catch (err) {
        if (!canLoad()) return null;
        throw err;
      }
    }

    async function loadList({ difficulty, recommended } = {}) {
      const preferred = difficulty
        ? '&difficulty=' + encodeURIComponent(difficulty)
        : recommended ? '&recommended=true' : '';
      if (preferred) {
        const response = await read(listPath + preferred);
        if (Array.isArray(response?.items) && response.items.length) return response.items;
      }
      const response = await read(listPath);
      if (!response) return null;
      return Array.isArray(response.items) ? response.items : [];
    }

    async function readVideo(id) {
      if (!/^\d+$/.test(String(id)) || Number(id) <= 0) return null;
      const response = await read('/video-resources/' + id);
      return Number(response?.video?.id) === Number(id) ? response.video : null;
    }

    async function loadMaterial(video, fromList) {
      if (!canLoad()) return null;
      let segments = captionRows(video.transcript_segments);
      if (fromList && !segments.length) {
        try {
          const detail = await readVideo(video.id);
          if (detail) video = { ...video, ...detail };
        } catch (err) {
          if (canLoad()) console.warn('Failed to load practice video detail:', err);
        }
        segments = captionRows(video.transcript_segments);
      }
      if (!segments.length) {
        const transcript = await read('/video-resources/' + encodeURIComponent(video.id) + '/transcript');
        if (transcript && Number(transcript.videoId) === Number(video.id)) {
          segments = captionRows(transcript.segments);
        }
      }
      return canLoad() ? { video, segments } : null;
    }

    async function selectVideo(items, requestedId) {
      if (!canLoad()) return null;
      const summary = requestedId
        ? items.find(item => String(item.id) === String(requestedId))
        : items[0];
      const video = summary || (requestedId ? await readVideo(requestedId) : null);
      if (!video || !canLoad()) return null;
      return { id: video.id, load: () => loadMaterial(video, Boolean(summary)) };
    }

    return { canLoad, loadList, selectVideo };
  }

  return { create };
});
