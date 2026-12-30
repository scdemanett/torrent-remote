/**
 * Torrent Remote - remote GUI for torrent daemons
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

import { readFile } from "fs/promises";
import path from "path";

const PLUGIN = "HtmlPagePlugin";

/**
 * Writes an HTML page that loads one entry point: fills in the
 * `<%= name %>` placeholders of the template and adds the entry's
 * scripts and stylesheets before `</head>`.
 */
export class HtmlPagePlugin {
    /**
     * @param {{ template: string, filename: string, entry: string, parameters?: Record<string, string> }} options
     */
    constructor(options) {
        this.options = options;
    }

    apply(compiler) {
        const { filename, entry, parameters = {} } = this.options;
        const template = path.resolve(compiler.context, this.options.template);
        const { Compilation, sources } = compiler.webpack;

        compiler.hooks.thisCompilation.tap(PLUGIN, (compilation) => {
            compilation.hooks.processAssets.tapPromise({
                name: PLUGIN,
                // before the content hashes are finalized, so that webpack
                // updates the file names in the page along with the files
                stage: Compilation.PROCESS_ASSETS_STAGE_OPTIMIZE_INLINE,
            }, async () => {
                // makes the dev server rebuild when the template changes
                compilation.fileDependencies.add(template);

                const files = compilation.entrypoints.get(entry).getFiles()
                    .filter((file) => compilation.getAsset(file)?.info.hotModuleReplacement !== true);
                const urls = (extension) => files.filter((file) => file.endsWith(extension)).map(encodeURI);
                const tags = [
                    ...urls(".js").map((url) => `<script defer src="${url}"></script>`),
                    ...urls(".css").map((url) => `<link href="${url}" rel="stylesheet">`),
                ];

                const html = (await readFile(template, "utf8"))
                    .replace(/<%= (\w+) %>/g, (_, name) => {
                        if (!(name in parameters)) throw new Error(`${this.options.template}: no value for ${name}`);
                        return parameters[name];
                    })
                    .replace("</head>", () => `${tags.map((tag) => `    ${tag}\n`).join("")}</head>`);
                compilation.emitAsset(filename, new sources.RawSource(html));
            });
        });
    }
}
