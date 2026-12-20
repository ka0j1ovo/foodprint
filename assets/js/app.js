/* 足迹 · Footprint
   一张中国地图，每个城市一个点；点开看那座城市吃到的东西。 */
(() => {
  "use strict";

  /* 配色：?theme=tomato|caramel|citrus 预览，记在 localStorage */
  const THEMES = ["tomato", "caramel", "citrus", "cinnabar"];
  try {
    const wanted = new URLSearchParams(location.search).get("theme");
    const saved = localStorage.getItem("foodprint.theme");
    const theme = THEMES.includes(wanted) ? wanted : (THEMES.includes(saved) ? saved : "tomato");
    document.documentElement.dataset.theme = theme;
    if (wanted) localStorage.setItem("foodprint.theme", wanted);
  } catch (error) {
    document.documentElement.dataset.theme = "tomato";
  }

  const DATA = window.FOOTPRINT || { places: [], total: 0 };
  const places = (DATA.places || []).filter((p) => p && p.photos && p.photos.length);
  const byId = new Map(places.map((p) => [p.id, p]));
  const isNarrow = () => window.matchMedia("(max-width: 820px)").matches;

  const el = {
    map: document.getElementById("map"),
    masthead: document.getElementById("masthead"),
    stats: document.getElementById("stats"),
    search: document.getElementById("search"),
    searchInput: document.getElementById("search-input"),
    searchClear: document.getElementById("search-clear"),
    list: document.getElementById("place-list"),
    listToggle: document.getElementById("list-toggle"),
    baseLabel: document.getElementById("base-label"),
    sheet: document.getElementById("sheet"),
    sheetEyebrow: document.getElementById("sheet-eyebrow"),
    sheetTitle: document.getElementById("sheet-title"),
    sheetMeta: document.getElementById("sheet-meta"),
    sheetBody: document.getElementById("sheet-body"),
    sheetClose: document.getElementById("sheet-close"),
    grid: document.getElementById("photo-grid"),
    lightbox: document.getElementById("lightbox"),
    lbImg: document.getElementById("lb-img"),
    lbPlace: document.getElementById("lb-place"),
    lbDate: document.getElementById("lb-date"),
    lbIndex: document.getElementById("lb-index"),
    lbPrev: document.getElementById("lb-prev"),
    lbNext: document.getElementById("lb-next"),
    lbClose: document.getElementById("lb-close"),
    toast: document.getElementById("toast"),
  };

  /* ---------------- 数字与文本 ---------------- */

  const totalPhotos = places.reduce((sum, p) => sum + p.photos.length, 0);

  function yearOf(date) {
    return date ? String(date).slice(0, 4) : "";
  }

  function rangeLabel(place) {
    const a = yearOf(place.first);
    const b = yearOf(place.last);
    if (!a) return "";
    return a === b ? a : `${a}—${b}`;
  }

  function dateLabel(dt) {
    if (!dt) return "";
    const [date, time] = String(dt).split(" ");
    const [y, m, d] = date.split("-");
    return `${y}.${m}.${d}${time ? ` · ${time}` : ""}`;
  }

  /* ---------------- 地图 ---------------- */

  const map = L.map(el.map, {
    center: [35.4, 104.2],
    zoom: 4,
    minZoom: 3,
    maxZoom: 13,
    maxBounds: [[12, 68], [56, 142]],
    maxBoundsViscosity: 0.75,
    zoomSnap: 0.25,
    zoomDelta: 0.75,
    wheelPxPerZoomLevel: 140,
    zoomControl: false,
    worldCopyJump: false,
    attributionControl: true,
  });
  map.attributionControl.setPrefix(false);

  const chinaBounds = L.latLngBounds([[17.5, 73], [54.5, 135.5]]);
  map.setMaxBounds(chinaBounds.pad(0.3));

  /* 矢量底图：省界，离线可用，也是 OSM 瓦片失败时的退路。
     放在瓦片层下面（z 180 < tilePane 200），开瓦片时自然被盖住。 */
  map.createPane("vectorBase");
  map.getPane("vectorBase").style.zIndex = "180";
  map.getPane("vectorBase").style.pointerEvents = "none";
  let vectorLayer = null;
  if (window.CHINA_GEO) {
    vectorLayer = L.geoJSON(window.CHINA_GEO, {
      pane: "vectorBase",
      interactive: false,
      style: {
        color: "#d3ceba",
        weight: 0.85,
        fillColor: "#f7f4ea",
        fillOpacity: 1,
        lineJoin: "round",
      },
    }).addTo(map);
  }

  /* 栅格底图：按顺序试，一个连不上就换下一个，全挂了退回矢量。
     故意不用 tile.openstreetmap.org —— 它会按使用政策给应用回一张
     "Access blocked" 的瓦片，HTTP 是 200，前端根本发现不了。 */
  const RASTER_BASES = [
    {
      key: "osmde",
      label: "OSM",
      url: "https://tile.openstreetmap.de/{z}/{x}/{y}.png",
      options: {
        maxZoom: 18,
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
      },
    },
    {
      key: "wikimedia",
      label: "OSM · Wikimedia",
      url: "https://maps.wikimedia.org/osm-intl/{z}/{x}/{y}.png",
      options: {
        maxZoom: 18,
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors · <a href="https://wikimediafoundation.org/" target="_blank" rel="noopener">Wikimedia</a>',
      },
    },
  ];

  let base = "vector";
  let rasterLayer = null;
  let rasterIndex = 0;
  let tileOk = 0;
  let tileBad = 0;
  let guardTimer = 0;

  map.attributionControl.addAttribution("省界数据：<a href=\"https://datav.aliyun.com/portal/school/atlas/area_selector\" target=\"_blank\" rel=\"noopener\">DataV.GeoAtlas</a>");

  function removeRaster() {
    window.clearTimeout(guardTimer);
    if (rasterLayer) {
      map.removeLayer(rasterLayer);
      rasterLayer = null;
    }
  }

  function addRaster(index) {
    removeRaster();
    rasterIndex = index;
    const spec = RASTER_BASES[index];
    tileOk = 0;
    tileBad = 0;
    rasterLayer = L.tileLayer(spec.url, { ...spec.options, minZoom: 2, crossOrigin: true });
    rasterLayer.on("tileload", () => {
      tileOk += 1;
      if (tileOk === 1) window.clearTimeout(guardTimer);
    });
    rasterLayer.on("tileerror", () => {
      tileBad += 1;
      if (tileOk === 0 && tileBad >= 4) nextRasterOrVector();
    });
    rasterLayer.addTo(map);
    guardTimer = window.setTimeout(() => {
      if (base === "osm" && tileOk === 0) nextRasterOrVector();
    }, 6000);
    el.baseLabel.textContent = `地图 · ${spec.label}`;
  }

  function nextRasterOrVector() {
    if (base !== "osm") return;
    const failed = RASTER_BASES[rasterIndex];
    if (rasterIndex + 1 < RASTER_BASES.length) {
      addRaster(rasterIndex + 1);
      toast(`${failed.label} 连不上，换成 ${RASTER_BASES[rasterIndex].label}`);
      return;
    }
    base = "vector";
    removeRaster();
    syncBaseButtons();
    el.baseLabel.textContent = "矢量底图";
    toast("地图瓦片都连不上，已切回矢量底图（省界）");
  }

  function syncBaseButtons() {
    document.querySelectorAll("[data-base]").forEach((button) => {
      button.classList.toggle("is-on", button.dataset.base === base);
    });
    document.body.dataset.base = base;
    window.requestAnimationFrame(layoutLabels);
    try { localStorage.setItem("foodprint.base", base); } catch (error) { /* 无痕模式 */ }
  }

  function setBase(next, quiet) {
    if (next === base) return;
    base = next;
    if (next === "osm") {
      addRaster(0);
      if (!quiet) toast("正在加载地图瓦片…");
    } else {
      removeRaster();
      el.baseLabel.textContent = "矢量底图";
    }
    syncBaseButtons();
  }

  /* ---------------- 城市标记 ---------------- */

  /* 拖动地图时不要误触标记（松手后 400ms 内的 click 不算） */
  let mapDragAt = 0;
  let mapPress = null;
  (function () {
    const box = map.getContainer();
    box.addEventListener("pointerdown", (event) => {
      mapPress = { x: event.clientX, y: event.clientY };
    }, true);
    box.addEventListener("pointermove", (event) => {
      if (!mapPress) return;
      if (Math.hypot(event.clientX - mapPress.x, event.clientY - mapPress.y) > 8) {
        mapDragAt = Date.now();
        mapPress = null;
      }
    }, true);
    box.addEventListener("pointercancel", () => { mapPress = null; }, true);
  })();
  function justDragged() {
    return Date.now() - mapDragAt < 400;
  }

  const markerLayer = L.layerGroup();
  const albumLayer = L.layerGroup();
  const markers = new Map();
  const albumStacks = new Map();

  function placeAlbums(place) {
    if (Array.isArray(place.albums) && place.albums.length) return place.albums;
    const buckets = new Map();
    (place.photos || []).forEach((photo, index) => {
      if (!photo.dish) return;
      if (!buckets.has(photo.dish)) buckets.set(photo.dish, []);
      buckets.get(photo.dish).push(index);
    });
    return [...buckets.entries()].map(([dish, photos]) => {
      const albumTags = [];
      photos.forEach((index) => {
        ((place.photos[index] && place.photos[index].tags) || []).forEach((tag) => {
          if (!albumTags.includes(tag)) albumTags.push(tag);
        });
      });
      return { dish, cuisine: place.cuisine || "", tags: albumTags, photos, emoji: place.emoji || "" };
    });
  }

  function albumCover(place, album) {
    const photo = place.photos[album.photos[0]];
    return photo ? photo.thumb || photo.src : "";
  }

  function albumEmoji(place, album) {
    return (album && album.emoji) || (place && place.emoji) || "🍽️";
  }

  let markerMode = "photo";

  function markerHtml(place, size) {
    const label = `<span class="marker__label">${escapeHtml(place.name)}</span>`;
    if (markerMode === "emoji" && place.emoji) {
      return `<span class="marker__emoji" style="font-size:calc(${Math.round(size * 1.5)}px * var(--mk))">${place.emoji}</span>${label}`;
    }
    return `<span class="marker__dot" style="--dot:${size}px"></span>${label}`;
  }

  function markerSizeFor(place) {
    return Math.round(Math.min(14.4, 8.8 + Math.sqrt(place.photos.length) * 1.2));
  }

  function repaintMarkers() {
    markers.forEach((marker, id) => {
      const place = byId.get(id);
      if (!place) return;
      marker.setIcon(
        L.divIcon({
          className: "marker",
          html: markerHtml(place, markerSizeFor(place)),
          iconSize: [0, 0],
          iconAnchor: [0, 0],
        })
      );
      if (currentPlace && currentPlace.id === id) marker.getElement()?.classList.add("is-active");
    });
    window.requestAnimationFrame(layoutLabels);
  }

  function setMarkerMode(mode, quiet) {
    if (mode !== "photo" && mode !== "emoji") return;
    const changed = mode !== markerMode;
    markerMode = mode;
    document.querySelectorAll("[data-marker]").forEach((button) => {
      button.classList.toggle("is-on", button.dataset.marker === mode);
    });
    try { localStorage.setItem("foodprint.marker", mode); } catch (error) { /* 无痕模式 */ }

    document.body.dataset.marker = mode;
    map.removeLayer(markerLayer);
    albumLayer.addTo(map);
    albumStacks.forEach(attachStack);
    if (!albumStacks.size) buildAlbumStacks();
    updateMarkerScale();
    window.requestAnimationFrame(layoutLabels);
    if (changed && !quiet) toast(mode === "emoji" ? "每个相册显示一个 emoji" : "图片模式：相册卡片");
  }

  places.forEach((place) => {
    if (typeof place.lat !== "number" || typeof place.lng !== "number") return;
    const size = markerSizeFor(place);
    const icon = L.divIcon({
      className: "marker",
      html: markerHtml(place, size),
      iconSize: [0, 0],
      iconAnchor: [0, 0],
    });
    const marker = L.marker([place.lat, place.lng], {
      icon,
      riseOnHover: true,
      keyboard: false,
      title: "",
    });
    marker.on("click", () => {
      if (justDragged()) return;
      openPlace(place.id);
    });
    marker.on("mouseover", () => showPeek(place));
    marker.on("mouseout", hidePeek);
    marker.addTo(markerLayer);
    markers.set(place.id, marker);
  });

  /* ---------------- 图片模式：城市旁的相册卡片 ---------------- */

  const EMOJI_TILE = 28;

  function emojiScale() {
    return Math.min(1.2, markerScale());
  }

  function albumTier() {
    const zoom = map.getZoom();
    if (markerMode === "emoji") {
      return zoom <= 5 ? 1 : zoom < 6.5 ? 3 : zoom < 8 ? 5 : 8;
    }
    return zoom <= 5 ? 1 : zoom < 7 ? 2 : 3;
  }

  function stackMetrics() {
    if (markerMode === "emoji") {
      const scale = emojiScale();
      return { emoji: true, tile: EMOJI_TILE * scale, gap: 4 * scale, lift: 8 * scale, scale };
    }
    const scale = markerScale();
    return { emoji: false, tile: 62 * scale, gap: 6 * scale, lift: 10 * scale, scale };
  }

  function stackPositions(count) {
    const m = stackMetrics();
    const step = m.tile + m.gap;
    const lift = -(m.tile / 2 + m.lift);
    const out = [];
    for (let i = 0; i < count; i += 1) {
      out.push([Math.round((i - (count - 1) / 2) * step), Math.round(lift)]);
    }
    return out;
  }

  let rankedStacks = [];
  let activeTag = "";

  function albumsFor(stack) {
    if (!activeTag) return stack.albums;
    return stack.albums.filter((album) => (album.tags || []).indexOf(activeTag) !== -1);
  }

  /* 点左栏标签：地图只显示这个标签的相册；再点一下取消 */
  function applyTagFilter() {
    hidePeek();
    resolveVisible();
    albumStacks.forEach(fillStack);
    window.requestAnimationFrame(layoutLabels);
  }

  /* 全国视角只显示相册最多的前 N 个城市，放大后逐步放开；N 随缩放增长 */
  function cityLimit() {
    const total = rankedStacks.length;
    if (!total) return 0;
    if (markerMode === "emoji") return total;
    const want = Math.round(16 * Math.pow(2, (map.getZoom() - 4.6) * 0.8));
    return Math.min(total, Math.max(8, want));
  }

  /* 城市能不能并排放得下：只在城市范围内排，不挤到别的城市头上。
     3 张排不下就 2 张，2 张排不下就 1 张，最少 1 张。 */
  function resolveVisible() {
    const metrics = stackMetrics();
    const tile = metrics.tile;
    const gap = metrics.gap;
    const lift = metrics.lift;
    const pad = 4 * metrics.scale;
    const items = [];
    const limit = activeTag ? Infinity : cityLimit();
    rankedStacks.forEach((stack, rank) => {
      if (typeof stack.place.lat !== "number") return;
      const albums = albumsFor(stack);
      if (!albums.length || rank >= limit) {
        stack.visible = 0;
        return;
      }
      const point = map.latLngToContainerPoint([stack.place.lat, stack.place.lng]);
      const maxK = Math.max(1, Math.min(albumTier(), albums.length, metrics.emoji ? 8 : 3));
      items.push({ stack, x: point.x, y: point.y, k: maxK, maxK });
    });
    const box = (item) => {
      const width = item.k * tile + (item.k - 1) * gap;
      return { x: item.x - width / 2, y: item.y - lift - tile, w: width, h: tile };
    };
    const hit = (a, b) => a.x < b.x + b.w + pad && a.x + a.w + pad > b.x
      && a.y < b.y + b.h + pad && a.y + a.h + pad > b.y;
    const inside = (px, py, b) => px > b.x - pad && px < b.x + b.w + pad
      && py > b.y - pad && py < b.y + b.h + pad;
    for (let guard = 0; guard < 80; guard += 1) {
      let changed = false;
      for (let i = 0; i < items.length && !changed; i += 1) {
        for (let j = i + 1; j < items.length; j += 1) {
          const a = items[i];
          const b = items[j];
          const ba = box(a);
          const bb = box(b);
          const clash = hit(ba, bb) || inside(b.x, b.y, ba) || inside(a.x, a.y, bb);
          if (!clash) continue;
          // 谁占的多先减谁；一样多就减相册多的那个
          let target = a;
          if (b.k > a.k || (b.k === a.k && b.maxK > a.maxK)) target = b;
          if (target.k > 1) {
            target.k -= 1;
            changed = true;
            break;
          }
        }
      }
      if (!changed) break;
    }
    if (metrics.emoji) {
      // 小 emoji 也总有挤在一起的城市：放不下的就藏起来，优先保留相册多的城市，别让点击被别的 emoji 盖住
      const kept = [];
      items.forEach((item) => {
        if (item.k < 1) return;
        const mine = box(item);
        const clash = kept.some((other) => {
          const theirs = box(other);
          return hit(mine, theirs) || inside(item.x, item.y, theirs) || inside(other.x, other.y, mine);
        });
        if (clash) item.k = 0;
        else kept.push(item);
      });
    }
    items.forEach((item) => { item.stack.visible = item.k; });
    albumStacks.forEach((stack) => {
      if (!items.some((item) => item.stack === stack)) stack.visible = 0;
    });
  }

  function contentStack(stack) {
    const place = stack.place;
    const albums = albumsFor(stack);
    const wrap = stack.el;
    if (!wrap || !albums.length) return;
    const visible = Math.min(albums.length, Math.max(0, stack.visible == null ? 1 : stack.visible));
    stack.visible = visible;
    if (!visible) return;
    const positions = stackPositions(visible);
    for (let i = 0; i < visible; i += 1) {
      const button = wrap.children[i];
      if (!button) continue;
      const albumIndex = (stack.start + i) % albums.length;
      const album = albums[albumIndex];
      button.dataset.album = String(albumIndex);
      button.style.setProperty("--dx", positions[i][0] + "px");
      button.style.setProperty("--dy", positions[i][1] + "px");
      button.title = album.dish;
      const img = button.querySelector("img");
      const cover = albumCover(place, album);
      if (img.getAttribute("src") !== cover) img.src = cover;
      img.alt = album.dish;
      const emojiEl = button.querySelector(".tile__emoji");
      if (emojiEl) {
        const emoji = albumEmoji(place, album);
        if (emojiEl.textContent !== emoji) emojiEl.textContent = emoji;
      }
    }
  }

  function fillStack(stack) {
    const place = stack.place;
    const albums = albumsFor(stack);
    if (!stack.el || !albums.length) return;
    const visible = Math.min(albums.length, Math.max(0, stack.visible == null ? 1 : stack.visible));
    stack.visible = visible;
    const wrap = stack.el;
    if (!visible) {
      while (wrap.children.length) wrap.lastChild.remove();
      return;
    }
    while (wrap.children.length < visible) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "tile";
      button.innerHTML = "<img alt=''><span class='tile__emoji'></span>";
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        if (justDragged()) return;
        const index = Number(button.dataset.album);
        const list = albumsFor(stack);
        if (Number.isNaN(index) || !list[index]) return;
        openAlbum(place, list[index]);
      });
      if (wrap.children.length === 0) {
        // 只在第一张卡上推进——所有卡同时换到下一批相册
        button.addEventListener("animationiteration", () => {
          const list = albumsFor(stack);
          if (markerMode !== "photo" || stack.paused || list.length < 2) return;
          stack.start = (stack.start + stack.visible) % list.length;
          contentStack(stack);
        });
      }
      wrap.appendChild(button);
    }
    while (wrap.children.length > visible) wrap.lastChild.remove();
    contentStack(stack);
  }

  function randomCycle(el, withDelay) {
    // 10 秒 ± 1.5 秒；再给一个随机相位，让各城市错开，不会整齐地一起淡入淡出
    const cycle = 8.5 + Math.random() * 3;
    el.style.setProperty("--cycle", cycle.toFixed(2) + "s");
    if (withDelay) el.style.setProperty("--delay", (-Math.random() * cycle).toFixed(2) + "s");
    return cycle;
  }

  function attachStack(stack) {
    if (stack.el) return;
    const wrap = stack.marker.getElement()?.querySelector(".album-stack");
    if (!wrap) return;
    stack.el = wrap;
    randomCycle(wrap, true);
    stack.albums.forEach((album) => {
      const cover = albumCover(stack.place, album);
      if (cover) {
        const preload = new Image();
        preload.decoding = "async";
        preload.src = cover;
      }
    });
    wrap.addEventListener("mouseenter", () => {
      stack.paused = true;
      wrap.classList.add("is-paused");
    });
    wrap.addEventListener("mouseleave", () => {
      stack.paused = false;
      wrap.classList.remove("is-paused");
    });
    fillStack(stack);
  }

  function buildAlbumStacks() {
    places.forEach((place) => {
      const albums = placeAlbums(place);
      if (!albums.length || typeof place.lat !== "number") return;
      const marker = L.marker([place.lat, place.lng], {
        icon: L.divIcon({
          className: "album-stack-wrap",
          html: `<div class="album-stack" data-id="${escapeHtml(place.id)}"></div>`,
          iconSize: [0, 0],
          iconAnchor: [0, 0],
        }),
        riseOnHover: true,
        keyboard: false,
        title: "",
      });
      marker.addTo(albumLayer);
      albumStacks.set(place.id, { marker, el: null, place, albums, start: 0, visible: 1, paused: false });
    });
    rankedStacks = [...albumStacks.values()].sort((a, b) =>
      b.albums.length - a.albums.length
      || b.place.photos.length - a.place.photos.length
      || String(a.place.name).localeCompare(String(b.place.name), "zh"));
    albumStacks.forEach(attachStack);
  }

  /* 圈和字号跟着缩放走：低倍时收小，高倍时放大。
     系数取 2^(0.28*(zoom-4.8))，以"整个中国刚好看清"那档（z≈4.8）为 1 倍。 */
  const MAP_SCALE_REF = 4.8;
  const MAP_SCALE_POWER = 0.28;
  let scaleFrame = 0;

  function markerScale() {
    const zoomFactor = Math.pow(2, MAP_SCALE_POWER * (map.getZoom() - MAP_SCALE_REF));
    // 同一个缩放级别下，窗口越小画面越"挤"，标记也跟着收一点
    const viewFactor = Math.min(1.12, Math.max(0.72, Math.sqrt(window.innerWidth / 1440)));
    return Math.min(1.65, Math.max(0.66, zoomFactor * viewFactor));
  }

  function updateMarkerScale() {
    const scale = markerScale();
    map.getContainer().style.setProperty("--mk", scale.toFixed(3));
    map.getContainer().style.setProperty("--emoji-tile", (EMOJI_TILE * emojiScale()).toFixed(1) + "px");
    resolveVisible();
    albumStacks.forEach(fillStack);
    layoutLabels();
  }

  function scheduleMarkerScale() {
    if (scaleFrame) return;
    scaleFrame = window.requestAnimationFrame(() => {
      scaleFrame = 0;
      updateMarkerScale();
    });
  }

  /* 标签引导线的 SVG 覆盖层（要早于下面的 map.on 声明，否则回调里会拿到未初始化的变量） */

  /* 标签引导线的 SVG 覆盖层（要在 map.on 之前建好） */
  const NS = "http://www.w3.org/2000/svg";
  const linkLayer = document.createElementNS(NS, "svg");
  linkLayer.setAttribute("class", "label-links");
  linkLayer.setAttribute("aria-hidden", "true");
  map.getContainer().appendChild(linkLayer);

  map.on("zoom zoomend", scheduleMarkerScale);
  map.on("movestart zoomstart", () => linkLayer.classList.add("is-hidden"));
  map.on("moveend zoomend", () => linkLayer.classList.remove("is-hidden"));
  map.on("resize", updateMarkerScale);
  map.on("zoomend", resolveVisible);
  window.addEventListener("resize", scheduleMarkerScale);

  if (markers.size) {
    const bounds = L.latLngBounds(places.filter((p) => p.lat).map((p) => [p.lat, p.lng]));
    const narrow = isNarrow();
    map.fitBounds(bounds, {
      paddingTopLeft: narrow ? [18, 176] : [352, 110],
      paddingBottomRight: narrow ? [18, 96] : [110, 110],
      maxZoom: narrow ? 4.4 : 4.9,
      animate: false,
    });
  }

  /* ---------------- 悬停时的照片小方框 ---------------- */

  const peek = {
    el: document.getElementById("photo-peek"),
    img: document.querySelector("#photo-peek img"),
    cap: document.getElementById("photo-peek-caption"),
    timer: 0,
    place: null,
    index: 0,
    latlng: null,
  };

  function peekPhotos(place) {
    return (place.photos || []).slice(0, 24);
  }

  function paintPeek() {
    if (!peek.place) return;
    const photos = peekPhotos(peek.place);
    if (!photos.length) return;
    const photo = photos[peek.index % photos.length];
    peek.img.style.opacity = "0";
    const url = photo.thumb || photo.src;
    const loader = new Image();
    loader.onload = () => {
      if (!peek.place) return;
      peek.img.src = url;
      peek.img.style.opacity = "1";
    };
    loader.src = url;
    if (peek.cap) peek.cap.textContent = `${peek.index + 1} / ${photos.length}`;
  }

  function positionPeek(latlng) {
    if (!peek.el) return;
    const point = map.latLngToContainerPoint(latlng);
    const rect = map.getContainer().getBoundingClientRect();
    peek.el.style.left = `${rect.left + point.x}px`;
    peek.el.style.top = `${rect.top + point.y - 12}px`;
  }

  function showPeek(place) {
    if (!peek.el) return;
    if (peek.place && peek.place.id === place.id) return;
    peek.place = place;
    peek.index = 0;
    peek.latlng = L.latLng(place.lat, place.lng);
    positionPeek(peek.latlng);
    peek.el.classList.add("is-on");
    peek.el.setAttribute("aria-hidden", "false");
    paintPeek();
    window.clearInterval(peek.timer);
    peek.timer = window.setInterval(() => {
      if (!peek.place) return;
      peek.index += 1;
      paintPeek();
    }, 950);
  }

  function hidePeek() {
    peek.place = null;
    window.clearInterval(peek.timer);
    peek.timer = 0;
    if (!peek.el) return;
    peek.el.classList.remove("is-on");
    peek.el.setAttribute("aria-hidden", "true");
  }

  map.on("move zoom", () => {
    if (peek.place && peek.latlng) positionPeek(peek.latlng);
  });

  map.on("moveend zoomend resize", () => {
    layoutLabels();
    if (peek.place && peek.latlng) positionPeek(peek.latlng);
  });

  /* ---------------- 矢量底图上常显地名（避让重叠） ---------------- */


  function labelBoxes(point, width, fontSize, gap) {
    const height = fontSize + 6;
    return {
      right: { x: point.x + gap, y: point.y - height / 2, w: width, h: height },
      left: { x: point.x - gap - width, y: point.y - height / 2, w: width, h: height },
      top: { x: point.x - width / 2, y: point.y - height - gap, w: width, h: height },
      bottom: { x: point.x - width / 2, y: point.y + gap, w: width, h: height },
      topRight: { x: point.x + gap * 0.8, y: point.y - height - gap * 0.55, w: width, h: height },
      topLeft: { x: point.x - gap * 0.8 - width, y: point.y - height - gap * 0.55, w: width, h: height },
      bottomRight: { x: point.x + gap * 0.8, y: point.y + gap * 0.55, w: width, h: height },
      bottomLeft: { x: point.x - gap * 0.8 - width, y: point.y + gap * 0.55, w: width, h: height },
    };
  }

  function drawLabelLinks(placed) {
    while (linkLayer.firstChild) linkLayer.removeChild(linkLayer.firstChild);
    const size = map.getSize();
    linkLayer.setAttribute("width", size.x);
    linkLayer.setAttribute("height", size.y);
    placed.forEach((entry) => {
      const { point, box, radius } = entry;
      const tx = Math.max(box.x, Math.min(point.x, box.x + box.w));
      const ty = Math.max(box.y, Math.min(point.y, box.y + box.h));
      const dx = tx - point.x;
      const dy = ty - point.y;
      const len = Math.hypot(dx, dy);
      if (len < radius + 3) return;              // 挨着就不用画
      const sx = point.x + (dx / len) * (radius + 1.5);
      const sy = point.y + (dy / len) * (radius + 1.5);
      const line = document.createElementNS(NS, "line");
      line.setAttribute("x1", sx.toFixed(1));
      line.setAttribute("y1", sy.toFixed(1));
      line.setAttribute("x2", tx.toFixed(1));
      line.setAttribute("y2", ty.toFixed(1));
      linkLayer.appendChild(line);
    });
  }

  function layoutLabels() {
    if (markerMode === "photo") {
      linkLayer.innerHTML = "";
      return;
    }
    const visibleAll = base === "vector";
    const boxes = [];
    const items = [];
    const size = map.getSize();
    markers.forEach((marker, id) => {
      const node = marker.getElement();
      const label = node && node.querySelector(".marker__label");
      const dot = node && node.querySelector(".marker__dot");
      if (!label) return;
      const point = map.latLngToContainerPoint(marker.getLatLng());
      // 圆点本身也算障碍：先把所有点占住，标签才不会再压在别的点上
      const dotSize = dot ? dot.offsetWidth : 12;
      boxes.push({ x: point.x - dotSize / 2, y: point.y - dotSize / 2, w: dotSize, h: dotSize });
      if (!visibleAll) {
        label.classList.remove("is-fitted");
        return;
      }
      const place = byId.get(id);
      const fontSize = parseFloat(window.getComputedStyle(label).fontSize) || 17;
      items.push({
        label,
        point,
        weight: place ? place.photos.length : 0,
        width: label.offsetWidth || 36,
        fontSize,
        dotSize,
      });
    });
    items.sort((a, b) => b.weight - a.weight);
    const placedLinks = [];
    items.forEach((item) => {
      let placed = false;
      const gap = Math.max(item.fontSize * 0.72, item.dotSize / 2 + 8);
      const candidates = labelBoxes(item.point, item.width, item.fontSize, gap);
      for (const [name, box] of Object.entries(candidates)) {
        const outside = box.x < 4 || box.y < 4 || box.x + box.w > size.x - 4 || box.y + box.h > size.y - 4;
        const clash = boxes.some(
          (other) =>
            box.x < other.x + other.w &&
            box.x + box.w > other.x &&
            box.y < other.y + other.h &&
            box.y + box.h > other.y
        );
        if (outside || clash) continue;
        item.label.style.setProperty("--gap", gap.toFixed(1) + "px");
        item.label.classList.remove("pos-left", "pos-top", "pos-bottom", "pos-top-right", "pos-top-left", "pos-bottom-right", "pos-bottom-left");
        if (name !== "right") item.label.classList.add("pos-" + name.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase()));
        boxes.push(box);
        placed = true;
        placedLinks.push({ point: item.point, box, radius: item.dotSize / 2 });
        break;
      }
      item.label.classList.toggle("is-fitted", placed);
    });
    if (visibleAll) drawLabelLinks(placedLinks);
    else drawLabelLinks([]);
  }

  /* ---------------- 列表与搜索 ---------------- */

  const allAlbums = [];
  places.forEach((place) => {
    placeAlbums(place).forEach((album) => allAlbums.push({ place, album }));
  });
  const TAG_ORDER = [
    "甜品", "面包蛋糕", "咖啡", "冰淇淋", "茶饮果汁", "酸奶鲜奶", "中式快餐",
    "日式料理", "韩式料理", "东南亚菜", "川菜", "粤菜", "湘菜", "东北菜", "北京菜",
    "江浙菜", "闽菜", "陕菜", "徽菜", "鲁菜", "内蒙菜", "西北菜", "新疆菜", "贵州菜",
    "湖北菜", "江西菜", "台湾菜", "米粉面", "包子粥点", "烧烤烤串", "烤肉",
    "火锅", "小吃", "麻辣烫", "西式快餐", "海鲜",
  ];
  const TAG_RANK = new Map(TAG_ORDER.map((tag, index) => [tag, index]));
  const tagOrder = [];
  const tagAlbums = new Map();
  allAlbums.forEach((item) => {
    const tags = item.album.tags && item.album.tags.length ? item.album.tags : ["未分类"];
    tags.forEach((tag) => {
      if (!tagAlbums.has(tag)) {
        tagAlbums.set(tag, []);
        tagOrder.push(tag);
      }
      tagAlbums.get(tag).push(item);
    });
  });
  tagOrder.sort((a, b) => {
    const ra = TAG_RANK.has(a) ? TAG_RANK.get(a) : 999;
    const rb = TAG_RANK.has(b) ? TAG_RANK.get(b) : 999;
    return ra - rb || String(a).localeCompare(String(b), "zh");
  });
  const openCuisines = new Set();

  function albumRow(item) {
    const { place, album } = item;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "album-row";
    button.innerHTML = `<img src="${albumCover(place, album)}" alt="" loading="lazy">
      <span class="album-row__dish"><span class="album-row__emoji">${escapeHtml(albumEmoji(place, album))}</span>${escapeHtml(album.dish)}</span>
      <span class="album-row__count">${album.photos.length} 张</span>`;
    button.addEventListener("click", () => openAlbum(place, album));
    return button;
  }

  function renderList(keyword) {
    const query = (keyword || "").trim().toLowerCase();
    el.list.innerHTML = "";
    const matches = query
      ? allAlbums.filter(({ place, album }) =>
          [album.dish, album.cuisine, place.name].concat(album.tags || []).filter(Boolean)
            .some((t) => String(t).toLowerCase().includes(query))
        )
      : allAlbums;
    if (!matches.length) {
      const empty = document.createElement("li");
      empty.className = "search__empty";
      empty.textContent = allAlbums.length ? "没有匹配的菜" : "还没有相册。放照片进 photo/，用 tools/tag.html 标注菜名。";
      el.list.appendChild(empty);
      return;
    }
    const groups = new Map();
    matches.forEach((item) => {
      const tags = item.album.tags && item.album.tags.length ? item.album.tags : ["未分类"];
      tags.forEach((tag) => {
        if (!groups.has(tag)) groups.set(tag, []);
        groups.get(tag).push(item);
      });
    });
    const sortedGroups = [...groups.entries()].sort((a, b) => {
      const ra = TAG_RANK.has(a[0]) ? TAG_RANK.get(a[0]) : 999;
      const rb = TAG_RANK.has(b[0]) ? TAG_RANK.get(b[0]) : 999;
      return ra - rb || String(a[0]).localeCompare(String(b[0]), "zh");
    });
    sortedGroups.forEach(([cuisine, items]) => {
      const li = document.createElement("li");
      li.className = "cuisine" + ((query || openCuisines.has(cuisine) || activeTag === cuisine) ? " is-open" : "")
        + (activeTag === cuisine ? " is-active" : "");
      const head = document.createElement("button");
      head.type = "button";
      head.className = "cuisine__head";
      head.innerHTML = `<span class="cuisine__caret">▸</span>
        <span class="cuisine__name">${escapeHtml(cuisine)}</span>
        <span class="cuisine__count">${items.length} 个相册</span>`;
      head.addEventListener("click", () => {
        if (activeTag === cuisine) {
          activeTag = "";
          openCuisines.delete(cuisine);
        } else {
          activeTag = cuisine;
          openCuisines.add(cuisine);
        }
        el.list.querySelectorAll(".cuisine.is-active").forEach((node) => node.classList.remove("is-active"));
        if (activeTag === cuisine) li.classList.add("is-active");
        renderList(el.searchInput.value);
        applyTagFilter();
      });
      const sub = document.createElement("div");
      sub.className = "cuisine__albums";
      items.forEach((item) => sub.appendChild(albumRow(item)));
      li.appendChild(head);
      li.appendChild(sub);
      el.list.appendChild(li);
    });
  }

  el.searchInput.addEventListener("input", () => {
    const value = el.searchInput.value;
    el.search.classList.toggle("is-filled", value.length > 0);
    renderList(value);
  });
  el.searchInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      const first = el.list.querySelector(".album-row");
      if (first) first.click();
    }
    if (event.key === "Escape") {
      el.searchInput.value = "";
      el.searchInput.blur();
      el.search.classList.remove("is-filled");
      renderList("");
    }
  });
  el.searchClear.addEventListener("click", () => {
    el.searchInput.value = "";
    el.search.classList.remove("is-filled");
    el.searchInput.focus();
    renderList("");
  });

  el.listToggle.addEventListener("click", () => {
    const collapsed = el.masthead.classList.toggle("is-collapsed");
    el.listToggle.setAttribute("aria-expanded", String(!collapsed));
  });

  if (isNarrow()) {
    el.masthead.classList.add("is-collapsed");
    el.listToggle.setAttribute("aria-expanded", "false");
  }

  /* ---------------- 相册抽屉 ---------------- */

  function prefersReducedMotion() {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  let currentPlace = null;
  let currentAlbum = null;

  function openAlbum(place, album, options) {
    if (!place || !album) return;
    const indexes = album.photos.slice();
    if (indexes.length === 1 && place.photos[indexes[0]]) {
      openLightbox(place, [place.photos[indexes[0]]], 0);
      return;
    }
    currentAlbum = album;
    openPlace(place.id, Object.assign({ albumIndexes: indexes, album: album }, options || {}));
  }

  function openPlace(id, options) {
    const place = byId.get(id);
    if (!place) return;
    hidePeek();
    currentPlace = place;
    currentAlbum = (options && options.album) || null;

    document.querySelectorAll(".marker.is-active").forEach((node) => node.classList.remove("is-active"));
    markers.get(id)?.getElement()?.classList.add("is-active");
    document.querySelectorAll(".place-item.is-active").forEach((node) => node.classList.remove("is-active"));
    document.querySelector(`.place-item[data-id="${cssEscape(id)}"]`)?.classList.add("is-active");

    const album = currentAlbum;
    if (album) {
      const albumTags = (album.tags || []).slice(0, 3).join(" · ");
      el.sheetEyebrow.textContent = (albumTags || "标签") + " · " + place.name;
      el.sheetTitle.textContent = album.emoji ? `${album.emoji} ${album.dish}` : album.dish;
      el.sheetMeta.textContent = `${album.photos.length} 张`;
      renderPhotos(place, album.photos);
    } else {
      el.sheetEyebrow.textContent = place.province || place.cuisine || "城市";
      el.sheetTitle.textContent = place.name;
      el.sheetMeta.textContent = [rangeLabel(place), `${place.photos.length} 张`].filter(Boolean).join(" · ");
      renderPhotos(place);
    }

    el.sheet.classList.add("is-open");
    el.sheet.setAttribute("aria-hidden", "false");
    if (isNarrow()) {
      el.masthead.classList.add("is-collapsed", "is-compact");
      el.listToggle.setAttribute("aria-expanded", "false");
    }
    el.sheetBody.scrollTop = 0;

    if (!options || options.fly !== false) focusPlace(place);
    if (location.hash !== `#/place/${encodeURIComponent(place.id)}`) {
      history.replaceState(null, "", `#/place/${encodeURIComponent(place.id)}`);
    }
  }

  function closePlace() {
    currentPlace = null;
    currentAlbum = null;
    el.masthead.classList.remove("is-compact");
    el.sheet.classList.remove("is-open");
    el.sheet.setAttribute("aria-hidden", "true");
    document.querySelectorAll(".marker.is-active").forEach((node) => node.classList.remove("is-active"));
    document.querySelectorAll(".place-item.is-active").forEach((node) => node.classList.remove("is-active"));
    if (location.hash.startsWith("#/place/")) {
      history.replaceState(null, "", location.pathname + location.search);
    }
  }

  function focusPlace(place) {
    if (typeof place.lat !== "number") return;
    const narrow = isNarrow();
    const padding = narrow
      ? { paddingTopLeft: [16, 96], paddingBottomRight: [16, Math.round(window.innerHeight * 0.66)] }
      : { paddingTopLeft: [356, 90], paddingBottomRight: [468, 80] };
    map.flyToBounds(L.latLng(place.lat, place.lng).toBounds(120000), {
      paddingTopLeft: padding.paddingTopLeft,
      paddingBottomRight: padding.paddingBottomRight,
      maxZoom: 8,
      duration: prefersReducedMotion() ? 0 : 0.9,
    });
  }

  function renderPhotos(place, indexes) {
    el.grid.innerHTML = "";
    const list = indexes ? indexes.map((index) => place.photos[index]).filter(Boolean) : place.photos.slice();

    list.forEach((photo, index) => {
      const figure = document.createElement("figure");
      figure.className = "photo-cell";
      figure.tabIndex = 0;
      figure.setAttribute("role", "button");
      figure.setAttribute("aria-label", `${place.name} ${dateLabel(photo.dt)} 的照片，点击放大`);
      figure.style.aspectRatio = photo.aspect ? String(photo.aspect) : "";
      figure.style.backgroundColor = photo.color || "var(--paper-deep)";
      const caption = photo.dish ? place.name + " · " + photo.dish : place.name;
      figure.innerHTML = `<img src="${photo.thumb || photo.src}" width="${photo.tw || photo.w || ""}" height="${photo.th || photo.h || ""}" loading="lazy" decoding="async" alt="${escapeHtml(place.name)} ${escapeHtml(caption)}">
        <figcaption>${escapeHtml(caption)}</figcaption>`;
      const img = figure.querySelector("img");
      img.addEventListener("load", () => img.classList.add("is-loaded"), { once: true });
      if (img.complete) img.classList.add("is-loaded");
      const open = () => openLightbox(place, list, index);
      figure.addEventListener("click", open);
      figure.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          open();
        }
      });
      el.grid.appendChild(figure);
    });
  }

  el.sheetClose.addEventListener("click", closePlace);

  /* ---------------- 灯箱 ---------------- */

  let lbPlace = null;
  let lbPhotos = [];
  let lbIndex = 0;

  function openLightbox(place, list, index) {
    lbPlace = place;
    lbPhotos = list || place.photos;
    lbIndex = index;
    el.lightbox.classList.add("is-open");
    el.lightbox.setAttribute("aria-hidden", "false");
    paintLightbox();
    document.body.style.overflow = "hidden";
  }

  function paintLightbox() {
    if (!lbPlace) return;
    const photo = lbPhotos[lbIndex];
    if (!photo) return;
    el.lbImg.classList.remove("is-loaded");
    el.lbImg.alt = `${lbPlace.name} ${dateLabel(photo.dt)}`;
    el.lbImg.src = photo.src;
    el.lbImg.onload = () => el.lbImg.classList.add("is-loaded");
    if (el.lbImg.complete) el.lbImg.classList.add("is-loaded");
    el.lbPlace.textContent = photo.dish || lbPlace.name;
    el.lbDate.textContent = lbPlace.name + " · " + dateLabel(photo.dt);
    el.lbIndex.textContent = `${lbIndex + 1} / ${lbPhotos.length}`;
    el.lbPrev.disabled = lbIndex === 0;
    el.lbNext.disabled = lbIndex === lbPhotos.length - 1;
    [1, 2, -1].forEach((delta) => {
      const near = lbPhotos[lbIndex + delta];
      if (near) new Image().src = near.src;
    });
    resetZoom();
  }

  function stepLightbox(delta) {
    if (!lbPlace) return;
    const next = lbIndex + delta;
    if (next < 0 || next >= lbPhotos.length) return;
    lbIndex = next;
    paintLightbox();
  }

  function closeLightbox() {
    el.lightbox.classList.remove("is-open");
    el.lightbox.setAttribute("aria-hidden", "true");
    document.body.style.overflow = "";
    el.lbImg.removeAttribute("src");
  }

  el.lbClose.addEventListener("click", closeLightbox);
  el.lbPrev.addEventListener("click", () => stepLightbox(-1));
  el.lbNext.addEventListener("click", () => stepLightbox(1));
  el.lightbox.addEventListener("click", (event) => {
    if (event.target === el.lightbox) closeLightbox();
  });

  /* 灯箱：双指/滚轮缩放，放大后单指拖动，缩回 1 倍才能左右翻页 */
  const zoom = { scale: 1, x: 0, y: 0 };
  let pinchStart = null;
  let panStart = null;
  let swipeStart = null;

  function applyZoom() {
    el.lbImg.style.transform =
      "translate(" + zoom.x.toFixed(1) + "px," + zoom.y.toFixed(1) + "px) scale(" + zoom.scale.toFixed(3) + ")";
    el.lightbox.classList.toggle("is-zoomed", zoom.scale > 1.02);
  }

  function resetZoom() {
    zoom.scale = 1;
    zoom.x = 0;
    zoom.y = 0;
    applyZoom();
  }

  function clampPan() {
    const rect = el.lbImg.getBoundingClientRect();
    const maxX = Math.max(0, (rect.width - window.innerWidth) / 2 + 40);
    const maxY = Math.max(0, (rect.height - window.innerHeight) / 2 + 40);
    zoom.x = Math.min(maxX, Math.max(-maxX, zoom.x));
    zoom.y = Math.min(maxY, Math.max(-maxY, zoom.y));
  }

  function zoomAround(nextScale, clientX, clientY) {
    const scale = Math.min(5, Math.max(1, nextScale));
    if (scale === 1) {
      resetZoom();
      return;
    }
    const rect = el.lbImg.getBoundingClientRect();
    const cx = clientX == null ? rect.left + rect.width / 2 : clientX;
    const cy = clientY == null ? rect.top + rect.height / 2 : clientY;
    const ratio = scale / zoom.scale;
    zoom.x = (zoom.x + (rect.left + rect.width / 2 - cx)) * ratio - (rect.left + rect.width / 2 - cx);
    zoom.y = (zoom.y + (rect.top + rect.height / 2 - cy)) * ratio - (rect.top + rect.height / 2 - cy);
    zoom.scale = scale;
    clampPan();
    applyZoom();
  }

  el.lightbox.addEventListener("wheel", (event) => {
    event.preventDefault();
    zoomAround(zoom.scale * (event.deltaY < 0 ? 1.12 : 0.89), event.clientX, event.clientY);
  }, { passive: false });

  el.lightbox.addEventListener("dblclick", (event) => {
    if (event.target !== el.lbImg) return;
    zoomAround(zoom.scale > 1.02 ? 1 : 2.4, event.clientX, event.clientY);
  });

  el.lightbox.addEventListener("touchstart", (event) => {
    if (event.touches.length === 2) {
      const [a, b] = event.touches;
      pinchStart = {
        distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
        scale: zoom.scale,
        x: zoom.x,
        y: zoom.y,
        cx: (a.clientX + b.clientX) / 2,
        cy: (a.clientY + b.clientY) / 2,
      };
      panStart = null;
      swipeStart = null;
      return;
    }
    if (event.touches.length === 1) {
      const touch = event.touches[0];
      if (zoom.scale > 1.02) {
        panStart = { x: touch.clientX, y: touch.clientY, ox: zoom.x, oy: zoom.y };
        swipeStart = null;
      } else {
        swipeStart = { x: touch.clientX, y: touch.clientY };
      }
    }
  }, { passive: true });

  el.lightbox.addEventListener("touchmove", (event) => {
    if (pinchStart && event.touches.length === 2) {
      event.preventDefault();
      const [a, b] = event.touches;
      const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      const scale = Math.min(5, Math.max(1, pinchStart.scale * (distance / pinchStart.distance)));
      const cx = (a.clientX + b.clientX) / 2;
      const cy = (a.clientY + b.clientY) / 2;
      zoom.scale = scale;
      zoom.x = pinchStart.x + (cx - pinchStart.cx);
      zoom.y = pinchStart.y + (cy - pinchStart.cy);
      clampPan();
      applyZoom();
      return;
    }
    if (panStart && event.touches.length === 1) {
      event.preventDefault();
      const touch = event.touches[0];
      zoom.x = panStart.ox + (touch.clientX - panStart.x);
      zoom.y = panStart.oy + (touch.clientY - panStart.y);
      clampPan();
      applyZoom();
    }
  }, { passive: false });

  el.lightbox.addEventListener("touchend", (event) => {
    if (pinchStart) {
      if (zoom.scale < 1.05) resetZoom();
      pinchStart = null;
      if (event.touches.length === 0) {
        panStart = null;
        swipeStart = null;
      }
      return;
    }
    if (panStart) {
      panStart = null;
      return;
    }
    if (swipeStart && event.changedTouches.length) {
      const dx = event.changedTouches[0].clientX - swipeStart.x;
      if (Math.abs(dx) > 46) stepLightbox(dx > 0 ? -1 : 1);
      swipeStart = null;
    }
  }, { passive: true });

  /* ---------------- 键盘 ---------------- */

  window.addEventListener("keydown", (event) => {
    const inField = /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName || "");
    if (el.lightbox.classList.contains("is-open")) {
      if (event.key === "Escape") closeLightbox();
      if (event.key === "ArrowLeft") stepLightbox(-1);
      if (event.key === "ArrowRight") stepLightbox(1);
      return;
    }
    if (event.key === "Escape" && currentPlace && !inField) closePlace();
  });

  /* ---------------- 底图按钮 / 缩放 ---------------- */

  document.querySelectorAll("[data-base]").forEach((button) => {
    button.addEventListener("click", () => setBase(button.dataset.base));
  });
  document.querySelectorAll("[data-marker]").forEach((button) => {
    button.addEventListener("click", () => setMarkerMode(button.dataset.marker));
  });
  document.getElementById("zoom-in").addEventListener("click", () => map.zoomIn(0.75));
  document.getElementById("zoom-out").addEventListener("click", () => map.zoomOut(0.75));

  try {
    const saved = localStorage.getItem("foodprint.base");
    setBase(saved === "vector" ? "vector" : "osm", true);
    const savedMarker = localStorage.getItem("foodprint.marker");
    setMarkerMode(savedMarker === "emoji" ? "emoji" : "photo", true);
  } catch (error) {
    setBase("osm", true);
    setMarkerMode("photo", true);
  }

  window.addEventListener("resize", () => map.invalidateSize());
  requestAnimationFrame(() => map.invalidateSize());
  window.setTimeout(() => map.invalidateSize(), 400);

  /* ---------------- 地址栏 ---------------- */

  function readHash() {
    const match = location.hash.match(/^#\/place\/(.+)$/);
    if (!match) return "";
    try { return decodeURIComponent(match[1]); } catch (error) { return ""; }
  }

  window.addEventListener("hashchange", () => {
    const id = readHash();
    if (id && byId.has(id)) openPlace(id);
    else if (!id) closePlace();
  });

  /* ---------------- 杂项 ---------------- */

  let toastTimer = 0;
  function toast(message) {
    el.toast.textContent = message;
    el.toast.classList.add("is-shown");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => el.toast.classList.remove("is-shown"), 3200);
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[char]);
  }

  function cssEscape(value) {
    return String(value).replace(/["\\]/g, "\\$&");
  }

  /* 初始状态 */
  const unassigned = Number(DATA.unassigned) || 0;
  document.body.dataset.base = base;
  window.requestAnimationFrame(() => {
    layoutLabels();
    window.setTimeout(layoutLabels, 250);
  });

  el.stats.innerHTML = `<b>${totalPhotos}</b> 张照片 · <b>${allAlbums.length}</b> 个相册 · <b>${tagOrder.length}</b> 个标签${
    unassigned ? ` · 待标注 ${unassigned}` : ""}`;
  el.listToggle.textContent = `全部标签 · ${tagOrder.length}`;
  renderList("");

  const initial = readHash();
  if (initial && byId.has(initial)) {
    openPlace(initial, { fly: false });
  } else {
    const wanted = (new URLSearchParams(location.search).get("city") || "").trim();
    if (wanted) {
      const exact = places.find((p) => p.name === wanted || (p.city && p.city.name === wanted));
      const fuzzy = places.find((p) => p.name.indexOf(wanted) !== -1 || wanted.indexOf(p.name) !== -1);
      if (exact) openPlace(exact.id);
      else if (fuzzy) openPlace(fuzzy.id);
      else {
        el.searchInput.value = wanted;
        el.search.classList.add("is-filled");
        renderList(wanted);
      }
    }
  }
})();























