const path = require("path");
const HtmlWebpackPlugin = require("html-webpack-plugin");
const CopyPlugin = require("copy-webpack-plugin");
const { GenerateSW } = require("workbox-webpack-plugin");

const isDevServer = process.argv.includes("serve");
console.log("Is dev server", isDevServer);

const plugins = [
  new HtmlWebpackPlugin({
    // Relative to output.path. (This used to be "../docs/index.html", which made
    // Workbox precache "/docs/index.html" - a URL that doesn't exist on the site -
    // so the app shell was never available offline.)
    filename: "index.html",
    template: "src/index.html",
  }),
  new CopyPlugin({
    patterns: [
      { from: "src/assets", to: "" },
      // GitHub Pages custom domain; output.clean would otherwise delete it
      { from: "CNAME", to: "" },
    ],
  }),
];

// Only use the service worker in production
if (!isDevServer) {
  plugins.push(
    new GenerateSW({
      swDest: "service-worker.js",
      maximumFileSizeToCacheInBytes: 10 * 1024 * 1024,
      exclude: [/\.map$/, /LICENSE/, /^CNAME$/],
      // The manifest launches "/index.html?source=applaunch"; Workbox only strips
      // utm_* and fbclid by default, so launching offline missed the precache.
      ignoreURLParametersMatching: [/^utm_/, /^fbclid$/, /^source$/],
      // Any navigation (e.g. "/", "/index.html?…") is served the cached app shell
      navigateFallback: "index.html",
      cleanupOutdatedCaches: true,
      // No skipWaiting: the page prompts the user and posts SKIP_WAITING, so an
      // update never swaps code underneath an in-progress recording.
    })
  );
}

module.exports = {
  mode: "production",
  devtool: isDevServer ? "eval-source-map" : "source-map",
  output: {
    path: isDevServer
      ? path.resolve(__dirname, "dev")
      : path.resolve(__dirname, "docs"), // Because this is where GitHub Pages likes it
    filename: isDevServer ? "[name].js" : "[name].[contenthash:8].js",
    chunkFilename: isDevServer ? "[name].js" : "[name].[contenthash:8].js",
    assetModuleFilename: "[contenthash:8][ext]",
    clean: true,
  },
  plugins,
  devServer: {
    port: 3030,
    devMiddleware: {
      writeToDisk: true,
    },
  },
  resolve: {
    extensions: [".tsx", ".ts", ".js"],
  },
  module: {
    rules: [
      {
        test: /\.(ts|tsx)$/,
        use: {
          loader: "babel-loader",
          options: {
            presets: ["@babel/preset-typescript"],
          },
        },
        exclude: /node_modules/,
      },
      {
        test: /\.(sa|sc|c)ss$/,
        use: ["style-loader", "css-loader", "sass-loader"],
      },
      {
        test: /\.(png|woff|woff2|eot|ttf|svg|gif)$/,
        type: "asset/resource",
      },
    ],
  },
  stats: {
    errorDetails: true,
  },
  // The whole app is precached by the service worker for offline use, so
  // bundle-size hints aren't actionable here
  performance: { hints: false },
};
