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
      window.afterRender = () => new Promise((resolve) => {
        const stop = scene.postRender.addEventListener(() => {
          stop();
          resolve();
        });
      });
      window.readMap = (bounds = false) => {
        const icons = [];
        const labels = [];
        const readyLabels = [];
        const softLabels = [];
        const softAlphas = new Set();
        const softDetails = [];
        let scaledBackground = false;
        const labelHeights = new Set();
        const displayHeights = new Set();
        const boxes = [];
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
              const soft = i > 0 && item.color?.alpha < 1;
              if (bounds && item.ready && !soft) {
                const { x, y, width, height } = Cesium.Billboard.getScreenSpaceBoundingBox(
                  item, item.computeScreenSpacePosition(scene)
                );
                boxes.push({ id: item.id, icon: i === 0, x, y, width, height, scaled: !!item.scaleByDistance });
              }
              if (i === 0) {
                icons.push(item.id);
              } else {
                labels.push(item.id);
                if (item.ready) {
                  readyLabels.push(item.id);
                }
                displayHeights.add(item.height * item.scale);
                if (soft) {
                  softLabels.push(item.id);
                  softAlphas.add(item.color.alpha);
                  scaledBackground ||= !!item.scaleByDistance;
                  if (item.height > 16) {
                    softDetails.push(item.id);
                  }
                } else {
                  labelHeights.add(item.height);
                }
              }
            }
          }
        }
        return {
          icons, labels, ready, readyLabels, boxes, softLabels, softDetails, scaledBackground, softAlphas: [...softAlphas],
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
      window.atChiba = () => atRange(23100, 140.124, 35.682, -77, -17.5);
      if (chiba) {
        atChiba();
      } else {
        atRange(30000, 139.7514233, 35.6762375, -60);
      }
    };
  }, chiba);
  await page.goto(origin + "/index.html");
  let normalSize;
  const check = async (name, count, detail = false, layout = false) => {
    const expectedHeight = detail ? (hidpi || chiba ? 32 : 24) : 16;
    const expectedScale = detail && (hidpi || chiba) ? 2 : 1;
    await page.waitForFunction(({ count, height, scale, compare }) => {
      if (!window.readMap) {
        return false;
      }
      const map = readMap();
      const settled = map.labelHeights.length === 1 && map.labelHeights[0] === height && map.scale === scale;
      return map.ready && map.icons.length === count && map.labels.length === count && (compare || settled);
    }, { count, height: expectedHeight, scale: expectedScale, compare: !!main }, { timeout: 10000 });
    const map = await page.evaluate((layout) => ({
      ...readMap(layout),
      elapsed: Math.round(performance.now() - started),
    }), layout);
    const { icons, labels, softLabels, softAlphas, labelMiB, elapsed, labelHeights, scale } = map;
    assert.equal(new Set(icons).size, count, name);
    assert.deepEqual(labels.sort(), icons.sort(), name);
    const foreground = count - softLabels.length;
    if (layout && !main) {
      assert.ok(foreground >= (chiba ? 10 : 1) && foreground < count, name + ": " + foreground + " foreground labels");
      assert.equal(map.scaledBackground, false, "Same text size for both layers");
      assert.equal(Math.max(...softAlphas), 0.75, name);
      assert.ok(Math.min(...softAlphas) > 0 && Math.min(...softAlphas) < 0.35, "Dense captions stay muted");
      assert.ok(foreground + map.softDetails.length <= 240, "Mobile detail budget");
      assert.equal(map.boxes.length, icons.length + foreground, name);
      for (const box of map.boxes.filter((box) => !box.icon)) {
        assert.ok(!box.scaled && box.height >= 18, "Legible text size");
        assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height);
        const conflict = map.boxes.find((other) => other !== box &&
          box.x < other.x + other.width && other.x < box.x + box.width &&
          box.y < other.y + other.height && other.y < box.y + box.height);
        assert.ok(!conflict, "Overlap: " + box.id + " and " + conflict?.id);
      }
    } else if (!main) {
      assert.equal(softLabels.length, 0, name);
    }
    if (!main) {
      assert.equal(map.imageRendering, "auto", name);
      normalSize ??= map.displayHeights[0];
      assert.deepEqual(map.displayHeights, [normalSize], name);
    }
    console.log(name, {
      count, foreground, background: softLabels.length, labelMiB, labelHeights, scale,
      ...(name === "Tokyo" && { readyMs: elapsed }),
    });
    return labels;
  };
  if (chiba) {
    const ids = await check("Chiba", 167, true, true);
    if (screenshot) {
      await page.screenshot({ path: screenshot.slice("--screenshot=".length) });
    }
    if (!main) {
      const id = "geoTweetTextOnly-5736";
      const query = "食品のみ営業";
      const { boxes, softDetails } = await page.evaluate(() => readMap(true));
      const tap = async (tweetId, icon, text) => {
        const box = boxes.find((b) => b.icon === icon && b.id === tweetId);
        assert.ok(box, tweetId);
        await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
        await page.locator("#tweetMessage").filter({ hasText: text }).waitFor({ state: "visible", timeout: 3000 });
        await page.evaluate(() => $("#tweetMessage").stop(true, true).hide());
      };
      assert.ok(softDetails.includes(id), "Isolated background caption uses high-resolution text");
      await tap(id, true, query);
      // Another tweet's faint caption crosses this marker.
      await tap("geoTweetTextOnly-5274", true, "船橋駅に籠城");
      await tap("geoTweetTextOnly-2350", false, "どこだここは");
      await page.fill("#searchQuery", query);
      await page.evaluate(() => textSearch());
      assert.deepEqual(await check("Single match", 1, true), [id]);
      await page.fill("#searchQuery", "");
      await page.evaluate(() => textSearch());
      assert.deepEqual(await check("Chiba after clearing", 167, true, true), ids);
      await page.evaluate(() => {
        atRange(2000);
        return afterRender();
      });
      await page.waitForFunction(() => {
        const { ready, icons, labels } = readMap();
        return ready && icons.length > 0 && icons.length === labels.length;
      }, null, { timeout: 10000 });
      const nearIds = await page.evaluate(() => readMap().icons.sort());
      assert.notDeepEqual(nearIds, ids);
      await page.evaluate(() => {
        atChiba();
        return afterRender();
      });
      assert.deepEqual(await check("Chiba after moving", 167, true, true), ids);
    }
    assert.deepEqual(errors, []);
    return;
  }
  const tokyo = await check("Tokyo", mobile ? 2861 : 3041, mobile, mobile);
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
