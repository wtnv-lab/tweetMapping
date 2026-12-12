#!/usr/bin/env node
"use strict";

// Run against the real map and z9 data, without an API token, imagery or an HTTP server.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright-core");

const root = path.resolve(__dirname, "..");
const cesium = path.join(path.dirname(require.resolve("cesium/package.json")), "Build/Cesium");
const mobile = process.argv.includes("--mobile");
const main = process.argv.find((arg) => arg.startsWith("--main="));
const source = fs.readFileSync(main ? main.slice(7) : path.join(root, "js/main.js"), "utf8");
const viewport = mobile ? { width: 390, height: 820 } : { width: 1280, height: 720 };
const origin = "http://localhost";

async function run(browser) {
  const page = await browser.newPage({ viewport, isMobile: mobile, hasTouch: mobile });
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
  await page.addInitScript(() => {
    window.startTest = (viewer) => {
      const scene = viewer.scene;
      scene.globe.show = scene.skyAtmosphere.show = scene.skyBox.show = false;
      scene.renderError.addEventListener((scene, error) => {
        throw error;
      });
      $(".titleScreen,#blackOut,#twCounter").hide();
      window.atRange = (range, lon = 139.7508397, lat = 35.6835836, pitch = -55) => {
        const target = Cesium.Cartesian3.fromDegrees(lon, lat);
        viewer.camera.lookAt(target, new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(pitch), range));
        viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
        scene.requestRender();
      };
      window.readMap = () => {
        const icons = [];
        const labels = [];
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
              (i === 0 ? icons : labels).push(item.id);
            }
          }
        }
        return { icons, labels, ready, labelMiB: Math.round(textureBytes / 1048576) };
      };
      window.started = performance.now();
      atRange(30000, 139.7514233, 35.6762375, -60);
    };
  });
  await page.goto(origin + "/index.html");
  const check = async (name, count) => {
    await page.waitForFunction((n) => {
      if (!window.readMap) {
        return false;
      }
      const map = readMap();
      return map.ready && map.icons.length === n && map.labels.length === n;
    }, count, { timeout: 10000 });
    const { icons, labels, labelMiB, elapsed } = await page.evaluate(() => ({
      ...readMap(),
      elapsed: Math.round(performance.now() - started),
    }));
    assert.deepEqual(labels.sort(), icons.sort(), name);
    assert.equal(new Set(icons).size, count, name);
    console.log(name, { count, labelMiB, ...(name === "Tokyo" && { readyMs: elapsed }) });
    return icons;
  };
  await check("Tokyo", mobile ? 2861 : 3041);
  await page.evaluate(() => atRange(2000));
  const near = await check("Near", mobile ? 147 : 78);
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
  assert.deepEqual(await check("Return", near.length), near);
  await page.fill("#searchQuery", "地震");
  await page.evaluate(() => textSearch());
  await check("Filtered", mobile ? 4 : 2);
  await page.fill("#searchQuery", "");
  await page.evaluate(() => textSearch());
  assert.deepEqual(await check("Cleared", near.length), near);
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
