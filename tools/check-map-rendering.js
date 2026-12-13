#!/usr/bin/env node
"use strict";

// Run against the real map and z9 data, without an API token, imagery or an HTTP server.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright-core");

const root = path.resolve(__dirname, "..");
const cesium = path.join(path.dirname(require.resolve("cesium/package.json")), "Build/Cesium");
const chiba = process.argv.includes("--chiba");
const mobile = chiba || process.argv.includes("--mobile");
const hidpi = process.argv.includes("--hidpi");
const screenshot = process.argv.find((arg) => arg.startsWith("--screenshot="));
const main = process.argv.find((arg) => arg.startsWith("--main="));
const source = fs.readFileSync(main ? main.slice(7) : path.join(root, "js/main.js"), "utf8");
const viewport = chiba ? { width: 420, height: 722 }
  : mobile ? { width: 390, height: 820 } : { width: 1280, height: 720 };
const origin = "http://localhost";

// Match Cesium 1.138's czm_nearFarScalar interpolation in the billboard shader.
function atDistance({ near, nearValue, far, farValue }, meters) {
  const t = (meters ** 2 - near ** 2) / (far ** 2 - near ** 2);
  return nearValue + (farValue - nearValue) * Math.max(0, Math.min(1, t)) ** 0.2;
}

async function run(browser) {
  const page = await browser.newPage({
    viewport,
    isMobile: mobile,
    hasTouch: mobile,
    deviceScaleFactor: chiba ? 3 : hidpi ? 2 : 1,
  });
  const errors = [];
  const requests = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    const file = url.pathname;
    if (file === "/js/app-config.js" || file === "/js/analytics.js") {
      return route.fulfill({ body: "", contentType: "text/javascript" });
    }
    if (file === "/js/main.js") {
      // Use a fixed camera path and repeatable heights without changing production code.
      const body = source
        .replace("navigationHelpButton: false,", "navigationHelpButton: false, baseLayer: false,")
        .replace("applySmartphoneGoogle2DLayer();", "")
        .replace("loadPhotogrammetry();", "")
        .replace("openingSequence(arReturnLocation);", "startTest(viewer); loadTweets();")
        .replace("changeViewPoint(2, 3);", "")
        .replace("Math.random()", "(parseInt(tweet.id.split('-').pop(), 10) * 0.61803398875 % 1)");
      return route.fulfill({ body, contentType: "text/javascript" });
    }
    const cesiumPath = file.split("/Build/Cesium/")[1];
    if (cesiumPath) {
      return route.fulfill({ path: path.join(cesium, cesiumPath), headers: { "Access-Control-Allow-Origin": "*" } });
    }
    if (url.origin !== origin) {
      return route.abort();
    }
    if (file.endsWith(".json")) {
      requests.push(file);
    }
    return route.fulfill({ path: path.join(root, file) });
  });
  await page.addInitScript((chiba) => {
    window.startTest = (viewer) => {
      const scene = viewer.scene;
      scene.globe.show = scene.skyAtmosphere.show = scene.skyBox.show = false;
      scene.renderError.addEventListener((scene, error) => {
        throw error;
      });
      $(".titleScreen,#blackOut,#twCounter").hide();
      window.atRange = (range, lon = 139.7508397, lat = 35.6835836, pitch = -55, heading = 0) => {
        const target = Cesium.Cartesian3.fromDegrees(lon, lat);
        const offset = new Cesium.HeadingPitchRange(Cesium.Math.toRadians(heading), Cesium.Math.toRadians(pitch), range);
        viewer.camera.lookAt(target, offset);
        viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
        scene.requestRender();
      };
      window.readMap = () => {
        const icons = [];
        const labels = [];
        const readyLabels = [];
        const labelHeights = new Set();
        const displayHeights = new Set();
        let labelScale;
        let fade;
        let iconCenter;
        let inconsistentCurves = 0;
        let displacedOrDimmed = 0;
        let textureBytes = 0;
        let ready = true;
        for (let i = 0; i < scene.primitives.length; i++) {
          const collection = scene.primitives.get(i);
          // Cesium 1.138 keeps its glyph atlas on an internal billboard collection.
          const atlas = collection.textureAtlas || collection._glyphBillboardCollection?.textureAtlas;
          if (i > 0) {
            textureBytes += atlas?.sizeInBytes || 0;
          }
          if (!collection.show) {
            continue;
          }
          ready = ready && collection.ready;
          for (let j = 0; j < collection.length; j++) {
            const item = collection.get(j);
            if (item.show) {
              if (i === 0 && !icons.length) {
                fade = item.translucencyByDistance;
                iconCenter = item.computeScreenSpacePosition(scene);
              }
              if (!Cesium.NearFarScalar.equals(fade, item.translucencyByDistance)) {
                inconsistentCurves++;
              }
              if (i === 0) {
                icons.push(item.id);
              } else {
                if (!labels.length) labelScale = item.scaleByDistance;
                if (!Cesium.NearFarScalar.equals(labelScale, item.scaleByDistance)) {
                  inconsistentCurves++;
                }
                labels.push(item.id);
                if (item.ready) {
                  readyLabels.push(item.id);
                }
                labelHeights.add(item.height);
                displayHeights.add(item.height * item.scale);
                if (item.pixelOffset.x !== 18 || item.pixelOffset.y !== 0 ||
                    item.horizontalOrigin !== Cesium.HorizontalOrigin.LEFT || item.color?.alpha !== 1) {
                  displacedOrDimmed++;
                }
              }
            }
          }
        }
        return {
          icons, labels, ready, readyLabels, labelScale, fade, iconCenter, inconsistentCurves, displacedOrDimmed,
          labelMiB: Math.round(textureBytes / 1048576),
          labelHeights: [...labelHeights],
          displayHeights: [...displayHeights],
          scale: scene.drawingBufferWidth / scene.canvas.clientWidth,
          imageRendering: getComputedStyle(scene.canvas).imageRendering,
        };
      };
      // Observe the initial switch only, outside the timed zoom benchmark.
      window.watchLabels = () => {
        const frames = [];
        const stop = scene.postRender.addEventListener(() => frames.push(readMap().readyLabels));
        window.finishWatching = () => {
          stop();
          return frames;
        };
      };
      window.started = performance.now();
      window.atTokyo = () => atRange(30000, 139.7514233, 35.6762375, -60);
      if (chiba) {
        atRange(23100, 140.124, 35.682, -77, -17.5);
      } else {
        atTokyo();
      }
    };
  }, chiba);
  await page.goto(origin + "/index.html");
  let normalSize;
  let scaleCurve;
  let fadeCurve;
  const check = async (name, count, detail = false) => {
    const expectedHeight = detail ? (hidpi ? 32 : 24) : 16;
    const expectedScale = detail && hidpi ? 2 : 1;
    await page.waitForFunction(({ count, height, scale, compare }) => {
      if (!window.readMap) {
        return false;
      }
      const map = readMap();
      const settled = map.labelHeights.length === 1 && map.labelHeights[0] === height && map.scale === scale;
      return map.ready && map.icons.length === count && map.labels.length === count && (compare || settled);
    }, { count, height: expectedHeight, scale: expectedScale, compare: !!main }, { timeout: 10000 });
    const map = await page.evaluate(() => ({
      ...readMap(),
      filtering: !!document.getElementById("searchQuery").value,
      elapsed: Math.round(performance.now() - started),
    }));
    const { icons, labels, labelMiB, elapsed, labelHeights, scale } = map;
    assert.deepEqual(labels.sort(), icons.sort(), name);
    assert.equal(new Set(icons).size, count, name);
    if (!main) {
      assert.equal(map.displacedOrDimmed, 0, name + ": uniform label placement and opacity");
      assert.equal(map.inconsistentCurves, 0, name + ": uniform distance curves");
      if (!scaleCurve) {
        scaleCurve = map.labelScale;
        fadeCurve = map.fade;
        const size = (meters) => map.displayHeights[0] * 12 / 16 * atDistance(scaleCurve, meters);
        const opacity = (meters) => atDistance(fadeCurve, meters);
        assert.ok(Math.abs(size(25000) - 15) < 0.5, "mid-range text size");
        for (const boundary of [8200, 100000]) {
          assert.ok(Math.abs(size(boundary - 10) - size(boundary + 10)) < 0.05, "no size jump");
          assert.ok(Math.abs(opacity(boundary - 10) - opacity(boundary + 10)) < 0.001, "no opacity jump");
        }
        for (const value of [size, opacity]) {
          assert.ok(value(2000) > value(25000) && value(25000) > value(100000) && value(100000) > value(1000000));
        }
      }
      assert.deepEqual(map.labelScale, scaleCurve, name + ": unchanged scale curve");
      assert.deepEqual(map.fade, map.filtering ? undefined : fadeCurve, name + ": distance fade except in search");
      assert.equal(map.imageRendering, "auto", name);
      normalSize ??= map.displayHeights[0];
      assert.deepEqual(map.displayHeights, [normalSize], name);
    }
    console.log(name, { count, labelMiB, labelHeights, scale, ...(name === "Tokyo" && { readyMs: elapsed }) });
    return icons;
  };
  const checkPicking = async () => {
    const { x, y } = await page.evaluate(() => readMap().iconCenter);
    const balloon = page.locator("#tweetMessage");
    const press = (dx, dy) => mobile ? page.touchscreen.tap(x + dx, y + dy) : page.mouse.click(x + dx, y + dy);
    for (const [dx, dy] of [[mobile ? -18 : -12, 0], [45, mobile ? -16 : -12]]) {
      await press(dx, dy);
      await balloon.filter({ hasText: "食品のみ営業" }).waitFor({ state: "visible", timeout: 2000 });
      await press(-45, -30);
      await balloon.waitFor({ state: "hidden", timeout: 2000 });
    }
    console.log(mobile ? "Tap" : "Click", "icon margin, label margin, empty space OK");
  };
  if (chiba) {
    const ids = await check("Chiba", 167);
    if (screenshot) {
      await page.screenshot({ path: screenshot.slice("--screenshot=".length) });
    }
    await page.fill("#searchQuery", "食品のみ営業");
    await page.evaluate(() => textSearch());
    assert.deepEqual(await check("Single match", 1), ["geoTweetTextOnly-5736"]);
    if (!main) await checkPicking();
    await page.fill("#searchQuery", "");
    await page.evaluate(() => textSearch());
    assert.deepEqual(await check("Chiba after clearing", 167), ids);
    assert.deepEqual(errors, []);
    return;
  }
  const tokyo = await check("Tokyo", mobile ? 2861 : 3041);
  await page.evaluate(() => {
    watchLabels();
    atRange(2000);
  });
  const near = await check("Near", mobile ? 147 : 78, true);
  const frames = await page.evaluate(() => finishWatching());
  if (!main) {
    const retained = near.filter((id) => tokyo.includes(id));
    assert.ok(frames.length && retained.length);
    for (const frame of frames) {
      const ids = new Set(frame);
      assert.equal(ids.size, frame.length, "Duplicate label during detail switch");
      assert.ok(retained.every((id) => ids.has(id)), "Missing label during detail switch");
    }
  }
  if (screenshot) {
    await page.screenshot({ path: screenshot.slice("--screenshot=".length) });
  }
  const move = async (from, to) => {
    const times = await page.evaluate(async ([from, to]) => {
      let previous = await new Promise(requestAnimationFrame);
      const intervals = [];
      for (let i = 1; i <= 36; i++) {
        atRange(from * Math.pow(to / from, i / 36));
        const now = await new Promise(requestAnimationFrame);
        intervals.push(now - previous);
        previous = now;
      }
      return intervals;
    }, [from, to]);
    console.log("Zoom to", to, {
      durationMs: Math.round(times.reduce((a, b) => a + b)),
      longestFrameMs: Math.round(Math.max(...times)),
    });
  };
  await move(2000, 1000000);
  await check("Wide", mobile ? 5121 : 5295);
  await move(1000000, 2000);
  assert.deepEqual(await check("Return", near.length, true), near);
  await page.fill("#searchQuery", "地震");
  await page.evaluate(() => textSearch());
  await check("Filtered", mobile ? 4 : 2, true);
  await page.fill("#searchQuery", "");
  await page.evaluate(() => textSearch());
  assert.deepEqual(await check("Cleared", near.length, true), near);
  await page.evaluate(() => atTokyo());
  assert.deepEqual(await check("Back to Tokyo", tokyo.length), tokyo);
  if (!main) {
    await page.evaluate(() => atRange(2000, 140.11218309, 35.80187349, -90));
    assert.deepEqual(await check("Isolated", 1, true), ["geoTweetTextOnly-5736"]);
    await checkPicking();
  }
  assert.deepEqual(errors, []);
  console.log("JSON requests", requests.length);
}

(async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    await run(browser);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
