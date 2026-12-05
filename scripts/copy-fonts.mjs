// Шрифты Excalidraw кладём рядом с приложением, чтобы не зависеть от внешнего CDN.
import { cpSync, existsSync } from "node:fs";

const src = "node_modules/@excalidraw/excalidraw/dist/prod/fonts";
const dst = "public/fonts";
if (!existsSync(dst)) {
  cpSync(src, dst, { recursive: true });
  console.log("fonts copied to", dst);
}
