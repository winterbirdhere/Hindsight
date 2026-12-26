const { merge } = require("webpack-merge");

// A bit of a hack since nx/web executors use target: 'web'
//https://github.com/nrwl/nx/blob/master/packages/web/src/utils/config.ts
module.exports = (config, context) => {
  // Nx copies every NX_* variable of the build computer into the page, including its folder paths.
  for (const { definitions } of config.plugins ?? []) {
    const env = definitions?.["process.env"];
    if (env) for (const key of Object.keys(env)) if (/^NX_/i.test(key)) delete env[key];
  }
  return merge(config, {
    // overwrite values here
    target: "electron-renderer",
    // Webpack's worker runtime otherwise defaults its chunk registry to
    // `global`, which is absent in a real browser WorkerGlobalScope.
    output: { globalObject: "globalThis" },
    externals: {
      // https://github.com/yan-foto/electron-reload/issues/71#issuecomment-588988382
      lzma: "commonjs lzma",
      fsevents: "require('fsevents')"
    }
  });
};
