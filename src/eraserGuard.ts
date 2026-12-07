import { CaptureUpdateAction, newElementWith } from "@excalidraw/excalidraw";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

// Ластик не стирает картинки.
// У Excalidraw нет фильтра для ластика (пропускает он только заблокированные элементы,
// а блокировать картинки насовсем нельзя — их не выделить и не подвинуть).
// Поэтому картинку, которую только что стёр ластик, сразу возвращаем с новой версией:
// собеседники получают уже восстановленную картинку, штрихи стираются как обычно.

export class EraserGuard {
  private alive = new Set<string>();
  private toastShown = false;

  constructor(
    private api: ExcalidrawImperativeAPI,
    /** версия пришла от собеседника — её не трогаем (картинку удалили намеренно) */
    private isRemote: (id: string, version: number) => boolean,
  ) {}

  /** вызывать из onChange */
  check(elements: readonly OrderedExcalidrawElement[], appState: AppState) {
    const erased =
      appState.activeTool.type === "eraser"
        ? elements.filter(
            (e) => e.type === "image" && e.isDeleted && this.alive.has(e.id) && !this.isRemote(e.id, e.version),
          )
        : [];

    const erasedIds = new Set(erased.map((e) => e.id));
    if (erased.length) {
      this.api.updateScene({
        elements: elements.map((e) => (erasedIds.has(e.id) ? newElementWith(e, { isDeleted: false }) : e)),
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      if (!this.toastShown) {
        this.toastShown = true;
        this.api.setToast({
          message: "Ластик не стирает картинки. Чтобы удалить картинку, выделите её и нажмите Delete.",
          duration: 4000,
        });
      }
    }

    this.alive = new Set(
      elements.filter((e) => e.type === "image" && (!e.isDeleted || erasedIds.has(e.id))).map((e) => e.id),
    );
  }
}
