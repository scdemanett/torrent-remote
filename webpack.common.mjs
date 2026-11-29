/**
 * Torrent Remote - remote GUI for torrent daemons
 * Copyright (C) 2023  qu1ck (mail at qu1ck.org)
 * Copyright (C) 2026  Steven Demanett
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import { execaSync } from "execa";
import path from "path";
import { readFile, writeFile, mkdir } from "fs/promises";
import CssMinimizerPlugin from "css-minimizer-webpack-plugin";
import HtmlWebpackPlugin from "html-webpack-plugin";
import MiniCssExtractPlugin from "mini-css-extract-plugin";
import CopyPlugin from "copy-webpack-plugin";
import * as url from "url";
import process from "process";

export const __dirname = url.fileURLToPath(new URL(".", import.meta.url));

const tauriConf = JSON.parse(await readFile("./src-tauri/tauri.conf.json"));

const gitVersion = process.env.TORRENT_REMOTE_VERSION ?? execaSync("git", ["describe", "--tags", "--dirty", "--always"]).stdout;
const versionInfo = `{
    "gitVersion": "${gitVersion}",
    "backendVersion": "${tauriConf.version}",
    "buildDate": ${Date.now()}
}`;
console.log(versionInfo);

await mkdir(path.join(__dirname, "src/build/"), { recursive: true });
const versionFile = path.resolve(path.join(__dirname, "src/build/version.json"));
// The dev server watches src/, so rewriting version.json on every start
// triggers an immediate recompile that renames the chunks under the page the
// Tauri window is loading. Keep the existing file when only the date changed.
const devServer = process.argv.includes("serve");
let keepVersionFile = false;
if (devServer) {
    try {
        const existing = JSON.parse(await readFile(versionFile, "utf8"));
        keepVersionFile = existing.gitVersion === gitVersion && existing.backendVersion === tauriConf.version;
    } catch {
        keepVersionFile = false;
    }
}
if (!keepVersionFile) {
    await writeFile(versionFile, versionInfo);
}

export default (mode) => ({
    mode,
    cache: {
        type: "filesystem",
        allowCollectingMemory: true,
    },
    entry: {
        main: "./src/index.tsx",
        createtorrent: "./src/createtorrent.tsx",
    },
    plugins: [
        new HtmlWebpackPlugin({
            title: "Torrent Remote",
            template: "src/index.html",
            excludeChunks: ["createtorrent"],
            templateParameters: {
                reactDevTools: mode === "production" ? "" : "<script src=\"http://localhost:8097\"></script>",
            },
        }),
        new HtmlWebpackPlugin({
            title: "Create torrent",
            template: "src/index.html",
            filename: "createtorrent.html",
            chunks: ["createtorrent"],
            templateParameters: {
                reactDevTools: mode === "production" ? "" : "<script src=\"http://localhost:8097\"></script>",
            },
        }),
        new MiniCssExtractPlugin({
            filename: "[name].bundle.css",
        }),
        new CopyPlugin({
            patterns: [
                { from: "./src-tauri/icons/32x32.png", to: "favicon.png" },
                { from: "./src-tauri/icons/128x128.png", to: "favicon128.png" },
            ],
        }),
    ],
    output: {
        filename: "[name].[contenthash].bundle.js",
        path: path.resolve(__dirname, "dist"),
        clean: true,
    },
    experiments: {
        topLevelAwait: true,
    },
    module: {
        rules: [
            {
                test: /\.css$/i,
                use: [
                    MiniCssExtractPlugin.loader,
                    {
                        loader: "css-loader",
                        options: {
                            modules: {
                                auto: true, // Enable CSS modules for .module.css files
                                namedExport: false, // Use default export instead of named exports
                                exportLocalsConvention: "camelCase",
                            },
                        },
                    },
                    "postcss-loader",
                ],
            },
            {
                test: /\.tsx?$/,
                use: "ts-loader",
                exclude: /node_modules/,
            },
            {
                test: /\.svg$/,
                issuer: /\.css$/,
                type: "asset/inline",
            },
            {
                test: /\.svg$/i,
                issuer: /\.[jt]sx?$/,
                use: [{
                    loader: "@svgr/webpack",
                    options: {
                        // keep viewBox so sized logos scale instead of being clipped
                        svgoConfig: {
                            plugins: [{ name: "preset-default", params: { overrides: { removeViewBox: false } } }],
                        },
                    },
                }],
            },
        ],
        parser: {
            javascript: {
                exportsPresence: "error",
                importExportsPresence: "error",
            },
        },
    },
    resolve: {
        extensions: [".tsx", ".ts", ".js"],
        modules: [
            path.resolve(__dirname, "node_modules"),
            path.resolve(__dirname, "src"),
        ],
    },
    // cache: false,
    stats: {
        preset: "normal",
        modulesSpace: 35,
        modulesSort: "!size",
        groupModulesByPath: false,
        groupModulesByExtension: false,
        // moduleAssets: false,
        // orphanModules: true,
    },
    optimization: {
        splitChunks: {
            // include all types of chunks
            chunks: "all",
            cacheGroups: {
                react: {
                    test: /[\\/]node_modules[\\/](react|react-dom)[\\/]/,
                    name: "vendors/react",
                },
                radix: {
                    test: /[\\/]node_modules[\\/](radix-ui|@radix-ui)[\\/]/,
                    name: "vendors/radix",
                },
                tanstack: {
                    test: /[\\/]node_modules[\\/]@tanstack[\\/]/,
                    name: "vendors/tanstack",
                },
                reactdnd: {
                    test: /[\\/]node_modules[\\/]@hello-pangea[\\/]dnd[\\/]/,
                    name: "vendors/reactdnd",
                },
                tauri: {
                    test: /[\\/]node_modules[\\/]@tauri-apps[\\/]/,
                    name: "vendors/tauri-api",
                },
                icons: {
                    test: /[\\/]node_modules[\\/]react-bootstrap-icons[\\/]/,
                    name: "vendors/bootstrap-icons",
                },
                flags: {
                    test: /[\\/]node_modules[\\/]flag-icons[\\/]/,
                    name: "vendors/flag-icons",
                    reuseExistingChunk: false,
                    enforce: true,
                },
                // other: {
                //     test: /[\\/]node_modules[\\/]/,
                //     priority: -1,
                //     name: "vendors/other",
                // },
            },
        },
        runtimeChunk: "single",
        moduleIds: "deterministic",
        minimizer: [
            "...", // Keeps existing minimizers
            mode === "production"
                ? new CssMinimizerPlugin({
                    minimizerOptions: {
                        // postcss-calc can not parse nested calc() with css variables (Tailwind tokens)
                        preset: ["default", { calc: false }],
                    },
                })
                : null,
        ],
    },
});
