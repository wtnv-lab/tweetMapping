(function () {
  const appConfig = window.APP_CONFIG || {};
  const googleMapsApiKey = appConfig.googleMapsApiKey || "";
  const cesiumIonToken = appConfig.cesiumIonToken || "";
  const cesiumGoogleMapsApiKey = appConfig.cesiumGoogleMapsApiKey || "";
  const viewPointsArray = appConfig.viewPoints || [
    { label: "日本全体", lat: 34.00934, lng: 135.843524, heading: -47, pitch: -50, range: 2000000 },
    { label: "東京都", lat: 35.67623749668245, lng: 139.75142329682316, heading: 0, pitch: -60, range: 30000 },
    { label: "皇居", lat: 35.6835836, lng: 139.7508397, heading: 0, pitch: -55, range: 2000 },
  ];
  const tilesetIonAssetId = appConfig.tilesetIonAssetId || 2275207;

  if (googleMapsApiKey) {
    const googleMapsScript = document.createElement("script");
    googleMapsScript.src =
      "https://maps.googleapis.com/maps/api/js?key=" +
      googleMapsApiKey +
      "&callback=initMap&loading=async";
    googleMapsScript.async = true;
    googleMapsScript.defer = true;
    window.initMap = function () {};
    document.head.appendChild(googleMapsScript);
  }

  if (cesiumIonToken) {
    Cesium.Ion.defaultAccessToken = cesiumIonToken;
  }
  if (cesiumGoogleMapsApiKey) {
    Cesium.GoogleMaps.defaultApiKey = cesiumGoogleMapsApiKey;
  }

  const cesiumContainerDiv = document.getElementById("cesiumContainer");
  const blackOutDiv = document.getElementById("blackOut");
  const loadingDiv = document.getElementById("twCounter");
  const tweetMessageDiv = document.getElementById("tweetMessage");
  const geoButtonDiv = document.getElementById("buttonGeo");

  let viewer;
  let photogrammetryTilesetPromise = null;
  let photogrammetryTileset = null;
  let tweetDisplayToneEnabled = false;
  let baseImageryLayer = null;
  let userLocationPointCollection = null;
  let userLocationGlowPoint = null;
  let userLocationCorePoint = null;

  const baseBrightnessDefault = 1.0;
  const baseBrightnessTweetDisplay = 0.5;

  const tweetTileIndexUrl = "data/czml/tweet-tiles/index.json";
  const legacyTweetJsonUrl = "data/czml/tweets.json";
  const arReturnLocationKey = "tweetMappingArReturnLocation";
  const arReturnLocationTtlMs = 10 * 60 * 1000;
  const arReturnViewHeightMeters = 2000.0;
  const trackingViewHeightMeters = 2000.0;
  const trackingMarkerHeightMeters = 20.0;
  const trackingGeoOptions = {
    enableHighAccuracy: false,
    maximumAge: 15000,
    timeout: 20000,
  };
  const trackingCameraUpdateIntervalMs = 5000;
  const trackingCameraUpdateMinDistanceMeters = 25;

  const tweetTextById = new Map();
  const tweetTiles = [];
  const tweetIconImageByName = new Map();
  const tweetIconLoadPromiseByName = new Map();
  const tweetLabelPages = [];
  const mobileTweets = [];
  let labelSheetId = 0;
  let tileZoom = 9;
  let initialTilesReady = false;
  let openingFinished = false;
  let tweetBillboards;
  let tweetDataPromise;
  let searchQuery = "";
  let tweetsDirty = true;
  let detailDensity = 1;
  let detailPending = false;
  let labelGrid;
  let imageFramesLeft = 0;
  let lastWidth = 0;
  let lastHeight = 0;
  let lastPixelRatio = 0;
  let locationTrackingEnabled = false;
  let locationWatchId = null;
  let lastTrackingCameraUpdateAt = 0;
  let lastTrackingCameraPosition = null;
  const isSmartphone = detectSmartphoneContext();
  const isArReturnNavigation = detectArReturnNavigation();
  const arReturnLocation = consumeArReturnLocation();
  const cullMarginPx = 32;
  const tilePrefetchMargin = 1;
  const tweetMinHeight = 200;
  const tweetMaxHeight = 700;
  const viewProjection = new Cesium.Matrix4();
  const lastViewProjection = new Cesium.Matrix4();
  const translucencyByDistance = new Cesium.NearFarScalar(500.0, 1.0, 3000000, 0.0);
  const iconSize = 16;
  const labelScaleByDistance = new Cesium.NearFarScalar(0.0, 1.4, 7500, 0.7);
  const normalLabel = {
    pixelOffset: new Cesium.Cartesian2(18, 0),
    horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
    scaleByDistance: labelScaleByDistance,
  };
  const mobilePlacements = [
    { pixelOffset: new Cesium.Cartesian2(12, 0), horizontalOrigin: Cesium.HorizontalOrigin.LEFT },
    { pixelOffset: new Cesium.Cartesian2(-12, 0), horizontalOrigin: Cesium.HorizontalOrigin.RIGHT },
    { pixelOffset: new Cesium.Cartesian2(0, -22), horizontalOrigin: Cesium.HorizontalOrigin.CENTER },
    { pixelOffset: new Cesium.Cartesian2(0, 22), horizontalOrigin: Cesium.HorizontalOrigin.CENTER },
  ];
  const backgroundPlacement = mobilePlacements[0];
  const mobileReadingHeightMeters = 100000;
  const labelSliceText = isSmartphone ? 10 : 20;
  const labelFontPx = 12;
  const labelRowHeight = 16;
  // Reserve the 1px atlas border to keep each texture within 1024px.
  const sheetSize = 1022;
  const labelScale = (11 * 96 / 72) / labelFontPx;
  const batchSize = 320;
  const detailLimit = isSmartphone ? 240 : 320;
  const detailStartLimit = Math.floor(detailLimit * 0.8);
  // Limit extra framebuffer work (including the background) on large displays.
  const detailPixelBudget = isSmartphone ? 1400000 : 4200000;
  const maxIdleLabelPages = isSmartphone ? 2 : 4;
  const textMeasure = document.createElement("canvas").getContext("2d");
  textMeasure.font = labelFontPx + "px sans-serif";

  function getDevice() {
    const ua = navigator.userAgent;
    if (ua.indexOf("iPhone") > 0 || ua.indexOf("iPod") > 0 || (ua.indexOf("Android") > 0 && ua.indexOf("Mobile") > 0)) {
      return 1;
    }
    if (ua.indexOf("iPad") > 0 || ua.indexOf("Android") > 0) {
      return 2;
    }
    return 0;
  }

  function detectSmartphoneContext() {
    const ua = navigator.userAgent || "";
    const uaMobile = /iPhone|iPod|Android.*Mobile|Windows Phone|BlackBerry|webOS|Opera Mini/i.test(ua);

    const shortEdge = Math.min(window.screen.width || 0, window.screen.height || 0);
    const longEdge = Math.max(window.screen.width || 0, window.screen.height || 0);
    const smartphoneScreen = shortEdge > 0 && shortEdge <= 480 && longEdge <= 932;

    const compactViewport = Math.min(window.innerWidth || 0, window.innerHeight || 0) <= 480;
    const coarsePointer =
      typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
    const touchDevice = (navigator.maxTouchPoints || 0) > 0;

    if (getDevice() === 1) {
      return true;
    }
    if (uaMobile) {
      return true;
    }
    if (touchDevice && coarsePointer && (smartphoneScreen || compactViewport)) {
      return true;
    }
    return false;
  }

  if (isSmartphone) {
    $(".titleImage").css("width", "100%");
  }
  window.requestAnimationFrame(loadCesium);

  function applySmartphoneGoogle2DLayer() {
    if (!isSmartphone) {
      return;
    }

    const googleRoadMapUrl =
      "https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}" +
      (googleMapsApiKey ? "&key=" + encodeURIComponent(googleMapsApiKey) : "");

    viewer.imageryLayers.removeAll();
    baseImageryLayer = viewer.imageryLayers.addImageryProvider(
      new Cesium.UrlTemplateImageryProvider({
        url: googleRoadMapUrl,
        credit: "Google",
        maximumLevel: 20,
      })
    );
    baseImageryLayer.brightness = 0.9;
  }

  function loadCesium() {
    viewer = new Cesium.Viewer(cesiumContainerDiv, {
      navigationHelpButton: false,
      navigationInstructionsInitiallyVisible: false,
      geocoder: false,
      timeline: false,
      animation: false,
      sceneModePicker: false,
      scene3DOnly: true,
      baseLayerPicker: false,
      requestRenderMode: true,
      maximumRenderTimeChange: Infinity,
      useBrowserRecommendedResolution: true,
    });

    // Cesium defaults to nearest-neighbour CSS upscaling on high-DPI screens.
    viewer.canvas.style.imageRendering = "auto";
    applySmartphoneGoogle2DLayer();
    if (!baseImageryLayer) {
      baseImageryLayer = viewer.imageryLayers.get(0);
    }
    if (baseImageryLayer) {
      baseImageryLayer.brightness = baseBrightnessDefault;
    }

    viewer.camera.frustum.fov = Cesium.Math.toRadians(80);

    const cesiumDiv = document.getElementById("cesiumContainer");
    function preventScroll(event) {
      event.preventDefault();
    }
    cesiumDiv.addEventListener("gesturestart", preventScroll, false);
    cesiumDiv.addEventListener("gesturechange", preventScroll, false);
    cesiumDiv.addEventListener("gestureend", preventScroll, false);

    if (!isSmartphone) {
      // Start photogrammetry loading as early as possible to reduce zoom-in lag.
      loadPhotogrammetry();
    }
    tweetDataPromise = prepareTweetData();
    openingSequence(arReturnLocation);
  }

  function applyTweetDisplayTone() {
    tweetDisplayToneEnabled = true;
    if (baseImageryLayer) {
      baseImageryLayer.brightness = baseBrightnessTweetDisplay;
    }
    if (photogrammetryTileset) {
      photogrammetryTileset.style = new Cesium.Cesium3DTileStyle({
        color: "rgba(110, 110, 110, 1)",
      });
    }
    viewer.scene.requestRender();
  }

  function delay(ms) {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  async function openingSequence(initialLocation) {
    const returning = initialLocation || isArReturnNavigation;
    if (returning) {
      $(".titleScreen").remove();
      if (initialLocation) {
        setViewToCoordinates(initialLocation.lon, initialLocation.lat);
      }
      startLocationTracking();
    } else {
      fadeInOut(blackOutDiv, 0);
      fadeInOut(loadingDiv, 0);
      await delay(2000);
      $(".titleScreen").fadeOut(1000, function () {
        $(this).remove();
      });
      changeViewPoint(0, 3);
      await delay(3000);
      changeViewPoint(1, 3);
      await delay(3000);
      fadeInOut(blackOutDiv, 1);
      fadeInOut(loadingDiv, 1);
    }
    viewer.scene.globe.show = isSmartphone;
    loadTweets();
  }

  function consumeArReturnLocation() {
    const queryLocation = consumeArReturnLocationFromQuery();
    if (queryLocation) {
      return queryLocation;
    }
    if (!window.sessionStorage) {
      return null;
    }
    try {
      const raw = window.sessionStorage.getItem(arReturnLocationKey);
      if (!raw) {
        return null;
      }
      window.sessionStorage.removeItem(arReturnLocationKey);
      const parsed = JSON.parse(raw);
      const lat = Number(parsed && parsed.lat);
      const lon = Number(parsed && parsed.lon);
      const timestamp = Number(parsed && parsed.timestamp);
      const isFresh = Number.isFinite(timestamp) && Date.now() - timestamp <= arReturnLocationTtlMs;
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !isFresh) {
        return null;
      }
      return { lat: lat, lon: lon };
    } catch (error) {
      return null;
    }
  }

  function detectArReturnNavigation() {
    try {
      const params = new URLSearchParams(window.location.search || "");
      return params.get("ar_return") === "1";
    } catch (error) {
      return false;
    }
  }

  function consumeArReturnLocationFromQuery() {
    try {
      const params = new URLSearchParams(window.location.search || "");
      const lat = Number(params.get("ar_return_lat"));
      const lon = Number(params.get("ar_return_lon"));
      const timestamp = Number(params.get("ar_return_ts"));
      const hasLat = Number.isFinite(lat);
      const hasLon = Number.isFinite(lon);
      if (!hasLat || !hasLon) {
        return null;
      }
      const hasTimestamp = Number.isFinite(timestamp);
      if (hasTimestamp && Date.now() - timestamp > arReturnLocationTtlMs) {
        return null;
      }
      if (window.history && typeof window.history.replaceState === "function") {
        const cleanUrl = window.location.pathname + window.location.hash;
        window.history.replaceState(null, "", cleanUrl);
      }
      return { lat: lat, lon: lon };
    } catch (error) {
      return null;
    }
  }

  function loadPhotogrammetry() {
    if (isSmartphone) {
      return Promise.resolve(null);
    }

    if (photogrammetryTilesetPromise) {
      return photogrammetryTilesetPromise;
    }

    const globe = viewer.scene.globe;
    globe.baseColor = Cesium.Color.fromCssColorString("#000000");

    photogrammetryTilesetPromise = (async function () {
      try {
        const tileset = viewer.scene.primitives.add(
          await Cesium.Cesium3DTileset.fromIonAssetId(tilesetIonAssetId, {
            // Keep early fetch, but reduce coarse LOD artifacts near ground.
            maximumScreenSpaceError: 24,
            skipLevelOfDetail: false,
            immediatelyLoadDesiredLevelOfDetail: true,
            preloadWhenHidden: true,
            cullWithChildrenBounds: true,
          })
        );
        photogrammetryTileset = tileset;
        tileset.dynamicScreenSpaceError = true;
        tileset.dynamicScreenSpaceErrorFactor = 1.5;
        tileset.dynamicScreenSpaceErrorDensity = 0.0012;
        if (tweetDisplayToneEnabled) {
          applyTweetDisplayTone();
        }
        viewer.scene.requestRender();
        return tileset;
      } catch (error) {
        console.log(error);
        return null;
      }
    })();

    return photogrammetryTilesetPromise;
  }

  function changeViewPoint(num, delay) {
    const viewPoint = viewPointsArray[num];
    const newHeading = Cesium.Math.toRadians(viewPoint.heading);
    const newPitch = Cesium.Math.toRadians(viewPoint.pitch);
    const center = Cesium.Cartesian3.fromDegrees(viewPoint.lng, viewPoint.lat);
    const boundingSphere = new Cesium.BoundingSphere(center, viewPoint.range);
    const headingPitchRange = new Cesium.HeadingPitchRange(newHeading, newPitch, viewPoint.range);

    viewer.camera.constrainedAxis = Cesium.Cartesian3.UNIT_Z;
    viewer.camera.flyToBoundingSphere(boundingSphere, {
      duration: delay,
      offset: headingPitchRange,
      easingFunction: Cesium.EasingFunction.CUBIC_IN_OUT,
    });
  }

  // The viewer is 3D-only. Test clip coordinates directly using one matrix for
  // the whole frame, including the same screen margin as the original culling.
  function onScreen(tweet, limitX, limitY, layout) {
    const m = viewProjection;
    const { x, y, z } = tweet.position;
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    const clipX = m[0] * x + m[4] * y + m[8] * z + m[12];
    const clipY = m[1] * x + m[5] * y + m[9] * z + m[13];
    if (
      w <= 0 || Math.abs(clipX) > limitX * w || Math.abs(clipY) > limitY * w ||
      m[2] * x + m[6] * y + m[10] * z + m[14] < 0
    ) {
      return false;
    }
    if (layout) {
      tweet.screenX = (1 + clipX / w) * lastWidth / 2;
      tweet.screenY = (1 - clipY / w) * lastHeight / 2;
    }
    return true;
  }

  function measureCaption(tweet) {
    if (tweet.captionWidth === undefined) {
      tweet.caption = tweet.text.length > labelSliceText ? tweet.text.slice(0, labelSliceText) + "..." : tweet.text;
      tweet.captionWidth = textMeasure.measureText(tweet.caption).width + 4;
    }
    return tweet.captionWidth;
  }

  // A reusable 4 CSS-pixel grid bounds the work even when thousands of pins overlap.
  function createLabelGrid(width, height) {
    const cell = 4;
    const columns = Math.ceil(width / cell);
    const rows = Math.ceil(height / cell);
    const taken = new Uint8Array(columns * rows);
    // Estimate overlap on a coarser grid, including captions that enter from the left.
    const bandWidth = 32;
    const bandHeight = Math.ceil(labelFontPx * labelScale);
    const bands = Math.ceil(width / bandWidth);
    const counts = new Uint16Array(bands * Math.ceil(height / bandHeight));
    // Bound the combined brightness of many overlapping lines without hiding any.
    const softColors = Array.from({ length: 128 }, (_, i) =>
      Cesium.Color.WHITE.withAlpha(0.75 / (1 + i / 2.5))
    );
    const controls = Array.from(
      document.querySelectorAll(".functions, .general-button, .cesium-widget-credits"),
      (element) => element.getBoundingClientRect()
    );
    const remaining = [];
    const background = [];
    const halfHeight = Math.ceil(labelRowHeight * labelScale / 2);

    function captionOverlap(tweet, count) {
      const left = tweet.screenX + backgroundPlacement.pixelOffset.x;
      const right = left + tweet.displayWidth;
      const x0 = Math.max(0, Math.floor(left / bandWidth));
      const x1 = Math.min(bands, Math.ceil(right / bandWidth));
      const y0 = Math.max(0, Math.floor((tweet.screenY - bandHeight / 2) / bandHeight));
      const y1 = Math.ceil(Math.min(height, tweet.screenY + bandHeight / 2) / bandHeight);
      let peak = 0;
      for (let y = y0; y < y1; y++) {
        for (let i = y * bands + x0; i < y * bands + x1; i++) {
          if (count) {
            counts[i]++;
          } else {
            peak = Math.max(peak, counts[i]);
          }
        }
      }
      return peak;
    }

    function reserve(left, top, right, bottom, check = false) {
      const x0 = Math.max(0, Math.floor(left / cell));
      const x1 = Math.min(columns, Math.ceil(right / cell));
      const y0 = Math.max(0, Math.floor(top / cell));
      const y1 = Math.min(rows, Math.ceil(bottom / cell));
      if (x0 >= x1 || y0 >= y1) {
        return false;
      }
      if (check) {
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            if (taken[y * columns + x]) {
              return false;
            }
          }
        }
      }
      for (let y = y0; y < y1; y++) {
        taken.fill(1, y * columns + x0, y * columns + x1);
      }
      return true;
    }

    function fits(tweet, placement) {
      const w = tweet.displayWidth;
      const offset = placement.pixelOffset;
      let x = tweet.screenX + offset.x;
      if (placement.horizontalOrigin === Cesium.HorizontalOrigin.RIGHT) {
        x -= w;
      } else if (placement.horizontalOrigin === Cesium.HorizontalOrigin.CENTER) {
        x -= w / 2;
      }
      const y = tweet.screenY + offset.y;
      if (x < 2 || x + w > width - 2 || y < halfHeight || y > height - halfHeight ||
          !reserve(x, y - halfHeight, x + w, y + halfHeight, true)) {
        return false;
      }
      tweet.labelLeft = x;
      tweet.labelY = y;
      return true;
    }

    return function placeLabels(tweets) {
      taken.fill(0);
      for (const rect of controls) {
        reserve(rect.left, rect.top, rect.right, rect.bottom);
      }
      const radius = iconSize / 2;
      for (const { screenX: x, screenY: y } of tweets) {
        reserve(x - radius, y - radius, x + radius, y + radius);
      }
      // Keep placements that still fit before filling the gaps with new labels.
      remaining.length = 0;
      background.length = 0;
      counts.fill(0);
      for (const tweet of tweets) {
        tweet.displayWidth = Math.ceil(measureCaption(tweet)) * labelScale;
        if (tweet.screenX < 0 || tweet.screenX > width || tweet.screenY < 0 || tweet.screenY > height) {
          background.push(tweet);
          continue;
        }
        if (!tweet.placement || tweet.placement === normalLabel || !fits(tweet, tweet.placement)) {
          remaining.push(tweet);
        }
      }
      for (const tweet of remaining) {
        let placement = null;
        for (const option of mobilePlacements) {
          if (fits(tweet, option)) {
            placement = option;
            break;
          }
        }
        if (placement) {
          setPlacement(tweet, placement);
        } else {
          background.push(tweet);
        }
      }
      for (const tweet of background) {
        captionOverlap(tweet, true);
      }
      for (const tweet of background) {
        const overlap = captionOverlap(tweet, false);
        // Zero means the caption is in the culling margin, outside the screen.
        tweet.wantsDetail = overlap > 0 && overlap <= 3;
        setPlacement(tweet, null, softColors[Math.max(0, Math.min(overlap, softColors.length) - 1)]);
      }
      return background;
    };
  }

  function setPlacement(tweet, placement, color = Cesium.Color.WHITE) {
    if (tweet.labelColor !== color) {
      tweet.labelColor = color;
      if (tweet.label) {
        tweet.label.color = color;
      }
      if (tweet.detail) {
        tweet.detail.color = color;
      }
    }
    if (tweet.placement === placement) {
      return;
    }
    tweet.placement = placement;
    // Unplaced captions keep the same size and offset as right-hand foreground text.
    const style = placement || backgroundPlacement;
    for (const label of [tweet.label, tweet.detail]) {
      if (!label) {
        continue;
      }
      label.horizontalOrigin = style.horizontalOrigin;
      label.pixelOffset = style.pixelOffset;
      label.scaleByDistance = style.scaleByDistance;
    }
  }

  function updateVisibleTweets() {
    const camera = viewer.camera;
    const canvas = viewer.scene.canvas;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const pixelRatio = window.devicePixelRatio || 1;
    if (!width || !height) {
      return;
    }
    Cesium.Matrix4.multiply(camera.frustum.projectionMatrix, camera.viewMatrix, viewProjection);
    const viewChanged =
      width !== lastWidth ||
      height !== lastHeight ||
      !Cesium.Matrix4.equals(viewProjection, lastViewProjection);
    if (!viewChanged && !tweetsDirty && pixelRatio === lastPixelRatio) {
      return;
    }
    lastPixelRatio = pixelRatio;
    if (viewChanged) {
      if (width !== lastWidth || height !== lastHeight) {
        labelGrid = null;
      }
      lastWidth = width;
      lastHeight = height;
      Cesium.Matrix4.clone(viewProjection, lastViewProjection);
      updateTileRange();
    }
    tweetsDirty = false;

    const limitX = 1 + (2 * cullMarginPx) / width;
    const limitY = 1 + (2 * cullMarginPx) / height;
    const newTweets = [];
    const altitude = camera.positionCartographic.height;
    const near = altitude < labelScaleByDistance.far + tweetMaxHeight;
    const layout = isSmartphone && !near && altitude < mobileReadingHeightMeters;
    mobileTweets.length = 0;
    const detailCandidates = [];
    let waiting = false;
    let addedIcons = false;
    for (const page of tweetLabelPages) {
      page.visible = false;
    }
    for (const tile of tweetTiles) {
      if (!tile.tweets) {
        waiting = waiting || (tile.visible && tile.loading);
        continue;
      }
      if (!tile.visible && !tile.wasVisible) {
        continue;
      }
      tile.wasVisible = tile.visible;
      for (const tweet of tile.tweets) {
        const visible = tile.visible && tweet.matches && onScreen(tweet, limitX, limitY, layout);
        if (tweet.billboard && tweet.billboard.show !== visible) {
          tweet.billboard.show = visible;
        }
        if (!visible) {
          if (tweet.label) {
            tweet.label.show = false;
          }
          continue;
        }
        if (layout) {
          if (!tweet.billboard) {
            tweet.billboard = addTweetIcon(tweet, tweetOptions(tweet));
            addedIcons = true;
          }
          mobileTweets.push(tweet);
        } else {
          setPlacement(tweet, normalLabel);
          collectLabel(tweet, near);
        }
      }
    }
    if (layout) {
      if (!labelGrid) {
        labelGrid = createLabelGrid(width, height);
      }
      const background = labelGrid(mobileTweets);
      for (const tweet of mobileTweets) {
        if (tweet.placement) {
          collectLabel(tweet, true);
        }
      }
      // Spend only the remaining detail budget on lightly overlapping captions.
      for (const tweet of background) {
        collectLabel(tweet, tweet.wantsDetail && detailCandidates.length < detailStartLimit);
      }
    }

    function collectLabel(tweet, detail) {
      tweet.wantsDetail = detail;
      if (detail && detailCandidates.length <= detailLimit) {
        detailCandidates.push(tweet);
      }
      if (tweet.label) {
        tweet.label.show = !detail || !tweet.detail || !tweet.detail.ready;
        tweet.page.visible = true;
      } else if (newTweets.length < batchSize) {
        newTweets.push(tweet);
      } else {
        tweetsDirty = true;
      }
    }
    if (newTweets.length) {
      addLabelSheet(newTweets);
    } else if (addedIcons) {
      requestImageFrames();
    }
    updateDetailLabels(detailCandidates, waiting || tweetsDirty);
    updateLabelPages();
    initialTilesReady = !waiting && !tweetsDirty;
  }

  function updateDetailLabels(candidates, loading) {
    // Leave some headroom before switching back to avoid resizing on every small pan.
    const detailedView = candidates.length > 0 && (detailDensity > 1
      ? candidates.length <= detailLimit
      : !loading && candidates.length <= detailStartLimit);
    const maxScale = Math.sqrt(detailPixelBudget / (lastWidth * lastHeight));
    const scale = detailedView ? Math.max(1, Math.min(lastPixelRatio, 2, maxScale)) : 1;
    if (viewer.resolutionScale !== scale) {
      viewer.resolutionScale = scale;
      viewer.scene.requestRender();
    }
    // Avoid undersampling small strokes when there is only one output pixel per CSS pixel.
    const density = detailedView ? (scale > 1.25 ? 2 : 1.5) : 1;
    if (density !== detailDensity) {
      for (const page of tweetLabelPages.filter((page) => page.density > 1)) {
        removeLabelPage(page);
      }
      detailDensity = density;
    }
    detailPending = false;
    if (!detailedView) {
      return;
    }
    if (!loading) {
      const missing = candidates.filter((tweet) => !tweet.detail);
      if (missing.length) {
        addLabelSheet(missing, density);
      }
    }

    // Leave the fast label visible while its higher-resolution replacement uploads.
    for (const page of tweetLabelPages) {
      if (page.density === 1) {
        continue;
      }
      for (const tweet of page.tweets) {
        const wanted = tweet.billboard.show && tweet.wantsDetail;
        tweet.detail.show = wanted && tweet.detail.ready;
        if (wanted) {
          page.visible = true;
          detailPending = detailPending || !tweet.detail.ready;
        }
      }
    }
  }

  function lonLatToTileXY(lon, lat, z) {
    const latClamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
    const n = Math.pow(2, z);
    const x = Math.floor(((lon + 180.0) / 360.0) * n);
    const latRad = Cesium.Math.toRadians(latClamped);
    const y = Math.floor(((1.0 - Math.log(Math.tan(latRad) + 1.0 / Math.cos(latRad)) / Math.PI) / 2.0) * n);
    return {
      x: Math.max(0, Math.min(n - 1, x)),
      y: Math.max(0, Math.min(n - 1, y)),
    };
  }

  function updateTileRange() {
    // Search results do not fade with distance.
    const camera = viewer.camera;
    const faded = !searchQuery && camera.positionCartographic.height > translucencyByDistance.far + tweetMaxHeight;
    const rect = faded ? undefined : camera.computeViewRectangle(viewer.scene.globe.ellipsoid);
    if (!rect) {
      for (const tile of tweetTiles) {
        tile.visible = false;
      }
      return;
    }
    const nw = lonLatToTileXY(Cesium.Math.toDegrees(rect.west), Cesium.Math.toDegrees(rect.north), tileZoom);
    const se = lonLatToTileXY(Cesium.Math.toDegrees(rect.east), Cesium.Math.toDegrees(rect.south), tileZoom);
    const crossesDateLine = rect.west > rect.east;

    // Only visit the non-empty tiles. The same pass also selects prefetch data.
    for (const tile of tweetTiles) {
      const dx = crossesDateLine
        ? Math.min(nw.x - tile.x, tile.x - se.x)
        : Math.max(nw.x - tile.x, tile.x - se.x);
      const gap = Math.max(dx, nw.y - tile.y, tile.y - se.y);
      tile.visible = gap <= 0;
      if (gap <= tilePrefetchMargin && !tile.tweets && !tile.loading && !tile.failed) {
        loadTile(tile);
      }
      if (gap > tilePrefetchMargin) {
        tile.failed = false;
      }
    }
  }

  function invalidateTweets() {
    tweetsDirty = true;
    viewer.scene.requestRender();
  }

  // Images enter the atlas after rendering. Keep requestRenderMode asleep
  // once they are ready, and bound the work if a texture fails.
  function requestImageFrames() {
    imageFramesLeft = 6;
    viewer.scene.requestRender();
  }

  function renderPendingImages() {
    if (
      imageFramesLeft &&
      (detailPending || !tweetBillboards.ready || tweetLabelPages.some((page) => page.visible && !page.labels.ready))
    ) {
      imageFramesLeft--;
      if (detailPending) {
        tweetsDirty = true;
      }
      viewer.scene.requestRender();
      return;
    }
    imageFramesLeft = 0;
    if (initialTilesReady && !openingFinished) {
      openingFinished = true;
      finishLoading();
    }
  }

  // Prefilter the 64px icon once; the atlas only uses bilinear filtering at draw time.
  function prepareTweetIcon(image) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = iconSize * 2;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return image;
    }
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  function loadTweetIcon(fileName) {
    if (tweetIconLoadPromiseByName.has(fileName)) {
      return tweetIconLoadPromiseByName.get(fileName);
    }
    const promise = new Promise(function (resolve) {
      const image = new Image();
      image.onload = async function () {
        if (image.decode) {
          try {
            await image.decode();
          } catch (error) {
            // Some browsers reject decode() even after a successful load.
          }
        }
        if (image.naturalWidth) {
          tweetIconImageByName.set(fileName, prepareTweetIcon(image));
        }
        resolve(tweetIconImageByName.get(fileName));
      };
      image.onerror = () => resolve(null);
      image.src = "data/icon/flags/" + fileName;
    });
    tweetIconLoadPromiseByName.set(fileName, promise);
    return promise;
  }

  function tweetOptions(tweet) {
    return {
      id: tweet.id,
      position: tweet.position,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
      translucencyByDistance: searchQuery ? undefined : translucencyByDistance,
    };
  }

  function addTweetIcon(tweet, options) {
    const fileName = tweet.img || "twitter.png";
    const billboard = tweetBillboards.add({ ...options, width: iconSize, height: iconSize });
    const image = tweetIconImageByName.get(fileName);
    if (image) {
      billboard.setImage(fileName, image);
    } else {
      loadTweetIcon(fileName).then(function (loaded) {
        if (loaded) {
          billboard.setImage(fileName, loaded);
        } else {
          billboard.image = "data/icon/flags/" + fileName;
        }
        requestImageFrames();
      });
    }
    return billboard;
  }

  // Keep a few recently visible pages for quick zoom reversals. Destroying a
  // whole collection also releases its texture atlas, unlike hiding a label.
  function updateLabelPages() {
    const idle = [];
    for (const page of tweetLabelPages) {
      page.labels.show = page.visible;
      if (page.visible) {
        page.lastUsed = performance.now();
      } else {
        idle.push(page);
      }
    }
    if (idle.length <= maxIdleLabelPages) {
      return;
    }
    idle.sort((a, b) => a.lastUsed - b.lastUsed);
    for (const page of idle.slice(0, idle.length - maxIdleLabelPages)) {
      removeLabelPage(page);
    }
  }

  function removeLabelPage(page) {
    for (const tweet of page.tweets) {
      if (page.density > 1) {
        tweet.detail = null;
        if (tweet.label) {
          tweet.label.show = tweet.billboard.show;
        }
      } else {
        tweet.label = null;
        tweet.page = null;
      }
    }
    viewer.scene.primitives.remove(page.labels);
    tweetLabelPages.splice(tweetLabelPages.indexOf(page), 1);
  }

  // Store one billboard per line, sharing a single canvas upload across the batch.
  function addLabelSheet(tweets, density = 1) {
    const rowHeight = labelRowHeight * density;
    // Fit two mobile batches per atlas when zooming out from a decluttered view.
    const maxHeight = isSmartphone && density === 1 ? sheetSize / 2 : sheetSize;
    let x = 0;
    let y = 0;
    let width = 0;
    const lines = [];
    for (const tweet of tweets) {
      const lineWidth = Math.ceil(measureCaption(tweet) * density);
      if (x + lineWidth > sheetSize) {
        x = 0;
        y += rowHeight;
      }
      if (y + rowHeight > maxHeight) {
        tweetsDirty = true;
        break;
      }
      lines.push({ tweet, text: tweet.caption, x, y, width: lineWidth });
      x += lineWidth;
      width = Math.max(width, x);
    }

    const sheet = document.createElement("canvas");
    sheet.width = width;
    sheet.height = lines[lines.length - 1].y + rowHeight;
    const ctx = sheet.getContext("2d");
    ctx.scale(density, density);
    ctx.font = textMeasure.font;
    ctx.textBaseline = "middle";
    ctx.fillStyle = "white";
    ctx.lineJoin = "round";
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "rgba(0, 0, 0, 0.85)";
    for (const line of lines) {
      const left = line.x / density + 2;
      const middle = line.y / density + labelRowHeight / 2;
      if (isSmartphone && density > 1) {
        ctx.strokeText(line.text, left, middle);
      }
      ctx.fillText(line.text, left, middle);
    }

    // Start a new collection before Cesium has to repack an entire full atlas.
    let page = tweetLabelPages.find((entry) => entry.density === density && entry.remaining >= sheet.height);
    if (!page) {
      const labels = viewer.scene.primitives.add(new Cesium.BillboardCollection({
        blendOption: Cesium.BlendOption.TRANSLUCENT,
      }));
      page = { labels, remaining: sheetSize, tweets: [], density };
      tweetLabelPages.push(page);
    }
    page.visible = true;
    page.remaining -= sheet.height + 1;

    const sheetId = "tweets-" + labelSheetId++;
    for (const line of lines) {
      const tweet = line.tweet;
      const options = tweetOptions(tweet);
      const label = page.labels.add({
        ...options,
        ...(tweet.placement || backgroundPlacement),
        color: tweet.labelColor,
        show: density === 1 && (!tweet.wantsDetail || !tweet.detail || !tweet.detail.ready),
        scale: labelScale / density,
      });
      if (line === lines[0]) {
        label.setImage(sheetId, sheet);
      }
      // Canvas rows run top to bottom, Cesium subregions start at the bottom.
      const bottom = sheet.height - line.y - rowHeight;
      label.setImageSubRegion(sheetId, new Cesium.BoundingRectangle(line.x, bottom, line.width, rowHeight));
      if (density > 1) {
        tweet.detail = label;
      } else {
        if (tweet.billboard) {
          tweet.billboard.show = true;
          tweet.billboard.translucencyByDistance = options.translucencyByDistance;
        } else {
          tweet.billboard = addTweetIcon(tweet, options);
        }
        tweet.label = label;
        tweet.page = page;
      }
      page.tweets.push(tweet);
    }
    requestImageFrames();
  }

  function cacheTweets(tile, tweets) {
    tile.tweets = [];
    for (const tweet of tweets) {
      if (!Number.isFinite(tweet.lon) || !Number.isFinite(tweet.lat) || tweetTextById.has(tweet.id)) {
        continue;
      }
      tweetTextById.set(tweet.id, tweet.text);
      const height = tweetMinHeight + (tweetMaxHeight - tweetMinHeight) * Math.random();
      tweet.position = Cesium.Cartesian3.fromDegrees(tweet.lon, tweet.lat, height);
      tweet.matches = tweet.text.includes(searchQuery);
      tile.tweets.push(tweet);
    }
    // Nearby labels tend to leave the viewport together.
    tile.tweets.sort((a, b) => a.lon - b.lon);
    if (tile.visible) {
      invalidateTweets();
    }
  }

  async function loadTile(tile, retry = true) {
    tile.loading = true;
    try {
      const data = await $.getJSON("data/czml/tweet-tiles/" + tile.path);
      cacheTweets(tile, data.tweets);
    } catch (error) {
      // A failed prefetch must not leave a permanent hole. Retry once now,
      // and allow a fresh attempt when the camera returns to this tile.
      if (retry) {
        await delay(500);
        return loadTile(tile, false);
      }
      tile.failed = true;
      console.warn("Tweet tile unavailable", tile.path);
      invalidateTweets();
    }
    tile.loading = false;
  }

  async function loadTileIndex() {
    try {
      const index = await $.getJSON(tweetTileIndexUrl);
      tileZoom = index.zoom;
      for (const [key, tile] of Object.entries(index.tiles)) {
        const [, x, y] = key.split("/");
        tweetTiles.push({ x: Number(x), y: Number(y), path: tile.path });
      }
    } catch (error) {
      const tweets = await $.getJSON(legacyTweetJsonUrl);
      // Group the original CZML like the z9 files so both use the same view bounds.
      const groups = new Map();
      for (const src of tweets) {
        const coords = (src.position && src.position.cartographicDegrees) || [];
        const lon = Number(coords[0]);
        const lat = Number(coords[1]);
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
          continue;
        }
        const { x, y } = lonLatToTileXY(lon, lat, tileZoom);
        const key = x + "/" + y;
        if (!groups.has(key)) {
          groups.set(key, { x, y, tweets: [] });
        }
        groups.get(key).tweets.push({
          id: String(src.id),
          text: String(src.text || ""),
          lon,
          lat,
          img: src.billboard && src.billboard.image,
        });
      }
      for (const tile of groups.values()) {
        cacheTweets(tile, tile.tweets);
        tweetTiles.push(tile);
      }
    }
  }

  function prepareTweetData() {
    const icon = loadTweetIcon("twitter.png");
    // A slow icon must not block the map. Late arrivals still update the billboards.
    return Promise.all([loadTileIndex(), Promise.race([icon, delay(3000)])]).catch(function (error) {
      console.warn("Tweet data unavailable", error);
    });
  }

  async function loadTweets() {
    await tweetDataPromise;
    tweetBillboards = viewer.scene.primitives.add(new Cesium.BillboardCollection({
      blendOption: Cesium.BlendOption.TRANSLUCENT,
    }));
    viewer.scene.preRender.addEventListener(updateVisibleTweets);
    viewer.scene.postRender.addEventListener(renderPendingImages);
    invalidateTweets();
  }

  function finishLoading() {
    applyTweetDisplayTone();
    loadingDiv.innerHTML = "<p class='twCounter'>Completed.</p>";
    fadeInOut(blackOutDiv, 0);
    fadeInOut(loadingDiv, 0);
    if (!arReturnLocation && !isArReturnNavigation) {
      changeViewPoint(2, 3);
    }
    descriptionBalloon();
  }

  // Faint glyphs are pickable in Cesium. Prefer the visible caption or closest
  // icon underneath, using the same screen coordinates as the mobile layout.
  function pickMobileTweet({ x, y }) {
    let nearest;
    let distanceSquared = Infinity;
    for (const tweet of mobileTweets) {
      if (tweet.placement && x >= tweet.labelLeft && x <= tweet.labelLeft + tweet.displayWidth &&
          Math.abs(y - tweet.labelY) <= labelRowHeight * labelScale / 2) {
        return tweet;
      }
      const dx = x - tweet.screenX;
      const dy = y - tweet.screenY;
      if (Math.abs(dx) <= iconSize / 2 && Math.abs(dy) <= iconSize / 2 &&
          dx * dx + dy * dy < distanceSquared) {
        nearest = tweet;
        distanceSquared = dx * dx + dy * dy;
      }
    }
    return nearest;
  }

  function descriptionBalloon() {
    $(".functions,.general-button").click(function () {
      $(tweetMessageDiv).hide();
    });

    viewer.camera.changed.addEventListener(function () {
      $(tweetMessageDiv).fadeOut(100);
    });

    viewer.screenSpaceEventHandler.setInputAction(function onLeftClick(movement) {
      const cameraPosRadians = viewer.camera.positionCartographic;
      const cameraPosLongitude = Cesium.Math.toDegrees(cameraPosRadians.longitude);

      const mobileTweet = pickMobileTweet(movement.position);
      const pickedObject = mobileTweet
        ? { id: mobileTweet.id, primitive: mobileTweet.billboard }
        : viewer.scene.pick(movement.position);
      if (!pickedObject) {
        $(tweetMessageDiv).hide();
        return;
      }

      const primitivePosition = pickedObject.primitive && pickedObject.primitive.position;
      if (!primitivePosition) {
        $(tweetMessageDiv).hide();
        return;
      }

      const objectPosCartographic = Cesium.Cartographic.fromCartesian(primitivePosition);
      const objectPosLongitude = Cesium.Math.toDegrees(objectPosCartographic.longitude);
      const distanceLongitude = Math.abs(cameraPosLongitude - objectPosLongitude);
      if (distanceLongitude >= 90) {
        return;
      }

      const pickedObjectId = pickedObject.id.toString();
      const text = tweetTextById.get(pickedObjectId);
      if (!text) {
        return;
      }
      const windowWidth = $(window).width();
      $(tweetMessageDiv).fadeIn(200);
      adjustDivPosition();

      $(window).click(function (e) {
        $(window).off("click");
        const rightMargin = windowWidth - e.pageX;
        $(tweetMessageDiv).html(text);

        if (!isSmartphone) {
          if (rightMargin < 320) {
            $(tweetMessageDiv).offset({ top: e.pageY + 8, left: e.pageX - 312 });
          } else {
            $(tweetMessageDiv).offset({ top: e.pageY + 8, left: e.pageX + 8 });
          }
        } else {
          $(tweetMessageDiv).offset({
            top: e.pageY + 8,
            left: windowWidth * 0.5 - 160,
          });
        }
      });
    }, Cesium.ScreenSpaceEventType.LEFT_DOWN);
  }

  function adjustDivPosition() {
    setTimeout(function () {
      const windowHeight = $(window).height();
      const pos = $(tweetMessageDiv).offset().top;
      const height = $(tweetMessageDiv).height();
      if (windowHeight - (pos + height) < 0) {
        $(tweetMessageDiv).offset({
          top: windowHeight - height - 12,
        });
      }
    }, 200);
  }

  function geocode() {
    const geocoder = new google.maps.Geocoder();
    const input = document.getElementById("inputtext").value;

    geocoder.geocode({ address: input }, function (results, status) {
      if (status !== "OK") {
        alert("見つかりません");
        return;
      }

      const viewport = results[0].geometry.viewport;
      const southWest = viewport.getSouthWest();
      const northEast = viewport.getNorthEast();
      const rectangle = Cesium.Rectangle.fromDegrees(
        southWest.lng(),
        southWest.lat(),
        northEast.lng(),
        northEast.lat()
      );
      viewer.camera.flyTo({
        destination: rectangle,
        easingFunction: Cesium.EasingFunction.CUBIC_IN_OUT,
      });
    });
  }

  function flyToMyLocation() {
    if (locationTrackingEnabled) {
      stopLocationTracking();
      return;
    }
    startLocationTracking();
  }

  function flyToCoordinates(lon, lat) {
    viewer.camera.flyTo({
      destination: Cesium.Cartesian3.fromDegrees(lon, lat, 3000.0),
      easingFunction: Cesium.EasingFunction.CUBIC_IN_OUT,
    });
  }

  function setViewToCoordinates(lon, lat) {
    viewer.camera.setView({
      destination: Cesium.Cartesian3.fromDegrees(lon, lat, arReturnViewHeightMeters),
    });
    viewer.scene.requestRender();
  }

  function setTrackingButtonState(active) {
    if (!geoButtonDiv) {
      return;
    }
    geoButtonDiv.classList.toggle("is-tracking", !!active);
  }

  function ensureUserLocationPoints() {
    if (userLocationPointCollection) {
      return;
    }
    userLocationPointCollection = viewer.scene.primitives.add(new Cesium.PointPrimitiveCollection());
    userLocationGlowPoint = userLocationPointCollection.add({
      pixelSize: 30,
      color: Cesium.Color.fromCssColorString("#ff9b2f").withAlpha(0.35),
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
      show: false,
    });
    userLocationCorePoint = userLocationPointCollection.add({
      pixelSize: 11,
      color: Cesium.Color.fromCssColorString("#ffd3a1").withAlpha(0.98),
      outlineColor: Cesium.Color.fromCssColorString("#ff7a00").withAlpha(0.95),
      outlineWidth: 2,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
      show: false,
    });
  }

  function showUserLocationPoint(lon, lat) {
    ensureUserLocationPoints();
    const pos = Cesium.Cartesian3.fromDegrees(lon, lat, trackingMarkerHeightMeters);
    userLocationGlowPoint.position = pos;
    userLocationCorePoint.position = pos;
    userLocationGlowPoint.show = true;
    userLocationCorePoint.show = true;
    viewer.scene.requestRender();
  }

  function hideUserLocationPoint() {
    if (!userLocationPointCollection) {
      return;
    }
    userLocationGlowPoint.show = false;
    userLocationCorePoint.show = false;
    viewer.scene.requestRender();
  }

  function shouldUpdateTrackingCamera(positionCartesian, force) {
    if (force || !lastTrackingCameraPosition) {
      return true;
    }
    const elapsed = Date.now() - lastTrackingCameraUpdateAt;
    if (elapsed < trackingCameraUpdateIntervalMs) {
      return false;
    }
    const movedMeters = Cesium.Cartesian3.distance(lastTrackingCameraPosition, positionCartesian);
    return movedMeters >= trackingCameraUpdateMinDistanceMeters;
  }

  function updateTrackingCamera(lon, lat, force) {
    const positionCartesian = Cesium.Cartesian3.fromDegrees(lon, lat, trackingMarkerHeightMeters);
    if (!shouldUpdateTrackingCamera(positionCartesian, force)) {
      return;
    }
    viewer.camera.setView({
      destination: Cesium.Cartesian3.fromDegrees(lon, lat, trackingViewHeightMeters),
    });
    lastTrackingCameraPosition = Cesium.Cartesian3.clone(positionCartesian, new Cesium.Cartesian3());
    lastTrackingCameraUpdateAt = Date.now();
    viewer.scene.requestRender();
  }

  function handleTrackedPosition(position) {
    if (!position || !position.coords) {
      return;
    }
    const lat = Number(position.coords.latitude);
    const lon = Number(position.coords.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return;
    }
    showUserLocationPoint(lon, lat);
    updateTrackingCamera(lon, lat, !lastTrackingCameraPosition);
  }

  function startLocationTracking() {
    if (!navigator.geolocation || typeof navigator.geolocation.watchPosition !== "function") {
      alert("この端末では現在地追跡を利用できません。");
      return;
    }
    if (locationTrackingEnabled) {
      return;
    }

    locationTrackingEnabled = true;
    lastTrackingCameraPosition = null;
    lastTrackingCameraUpdateAt = 0;
    setTrackingButtonState(true);

    locationWatchId = navigator.geolocation.watchPosition(
      function (position) {
        handleTrackedPosition(position);
      },
      function (error) {
        alert("現在地の追跡に失敗しました: " + error.message);
        stopLocationTracking();
      },
      trackingGeoOptions
    );

    navigator.geolocation.getCurrentPosition(
      function (position) {
        handleTrackedPosition(position);
      },
      function () {
        // watchPositionで更新が届く可能性があるため、ここでは何もしない。
      },
      trackingGeoOptions
    );
  }

  function stopLocationTracking() {
    if (!locationTrackingEnabled) {
      return;
    }
    locationTrackingEnabled = false;
    setTrackingButtonState(false);
    if (locationWatchId !== null && navigator.geolocation && typeof navigator.geolocation.clearWatch === "function") {
      navigator.geolocation.clearWatch(locationWatchId);
    }
    locationWatchId = null;
    lastTrackingCameraPosition = null;
    lastTrackingCameraUpdateAt = 0;
    hideUserLocationPoint();
  }

  window.addEventListener("pagehide", function () {
    stopLocationTracking();
  });

  function textSearch() {
    $(tweetMessageDiv).hide();
    const wasSearching = !!searchQuery;
    searchQuery = String(document.getElementById("searchQuery").value).trim();
    for (const tile of tweetTiles) {
      if (!tile.tweets) {
        continue;
      }
      for (const tweet of tile.tweets) {
        tweet.matches = tweet.text.includes(searchQuery);
        if (tweet.matches) {
          const fade = searchQuery ? undefined : translucencyByDistance;
          if (tweet.billboard) {
            tweet.billboard.translucencyByDistance = fade;
          }
          if (tweet.label) {
            tweet.label.translucencyByDistance = fade;
          }
          if (tweet.detail) {
            tweet.detail.translucencyByDistance = fade;
          }
        }
      }
    }
    if (tweetBillboards) {
      if (wasSearching !== !!searchQuery) {
        updateTileRange();
      }
      invalidateTweets();
    }
  }

  function fadeInOut(layer, param) {
    if (param === 0) {
      $(layer).fadeOut("slow");
      viewer.trackedEntity = undefined;
      return;
    }
    $(layer).fadeIn("slow");
  }

  function about() {
    window.open("https://github.com/wtnv-lab/tweetMapping");
  }

  window.geocode = geocode;
  window.flyToMyLocation = flyToMyLocation;
  window.textSearch = textSearch;
  window.about = about;
})();
