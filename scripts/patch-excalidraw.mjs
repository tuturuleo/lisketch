// Ластик не трогает картинки: ни подсветки «будет стёрто», ни стирания.
// В Excalidraw 0.18 нет настройки для этого, поэтому правим две строки в handleEraser
// (в dev- и prod-сборке пакета). Заодно `return` → `continue`: иначе ластик, наткнувшись
// на заблокированный элемент (или картинку), пропускал и всё, что нарисовано поверх.
// Скрипт идемпотентен и падает, если код Excalidraw изменился — тогда патч надо обновить.
import { readFileSync, writeFileSync } from "node:fs";

const base = "node_modules/@excalidraw/excalidraw/dist/";
const patches = {
  "dev/index.js": [
    [
      `          if (element.locked) {\n            return;\n          }\n          if (event.altKey) {`,
      `          if (element.locked || element.type === "image") {\n            continue;\n          }\n          if (event.altKey) {`,
    ],
    [
      `              for (const elem of elems) {\n                if (event.altKey) {`,
      `              for (const elem of elems) {\n                if (elem.type === "image") {\n                  continue;\n                }\n                if (event.altKey) {`,
    ],
  ],
  "prod/index.js": [
    [
      `for(let h of u){if(h.locked)return;if(t.altKey?this.elementsPendingErasure`,
      `for(let h of u){if(h.locked||h.type==="image")continue;if(t.altKey?this.elementsPendingErasure`,
    ],
    [
      `for(let x of b)t.altKey?this.elementsPendingErasure.delete(x.id)`,
      `for(let x of b)if(x.type!=="image")t.altKey?this.elementsPendingErasure.delete(x.id)`,
    ],
  ],
};

for (const [file, list] of Object.entries(patches)) {
  const path = base + file;
  let src = readFileSync(path, "utf8");
  for (const [from, to] of list) {
    if (src.includes(to)) continue; // уже применён
    const n = src.split(from).length - 1;
    if (n !== 1) throw new Error(`patch-excalidraw: в ${file} фрагмент найден ${n} раз — обновите патч`);
    src = src.replace(from, to);
  }
  writeFileSync(path, src);
}
console.log("patch-excalidraw: ластик пропускает картинки");
