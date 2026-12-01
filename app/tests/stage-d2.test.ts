import { describe, expect, it, vi } from "vitest";
import bundled from "../resources/catalog.json";
import { ModelWatchdog } from "../src/main/engine/model-watchdog";
import { defaultModel } from "../src/shared/catalog";
import { catalogSchema } from "../src/shared/catalog-schema";
import { MODEL_TIMEOUT_MESSAGE, modelWaitState } from "../src/shared/model-wait";
import { commandLabel, groupTurns, mergeRepeats, turnContent } from "../src/renderer/turns";
import type { ChatPart } from "../src/shared/api";

describe("этап D2", () => {
  it("сворачивает ход после ответа, сохраняя ответ и действия", () => {
    const parts: ChatPart[] = [
      { id: "u", kind: "user", text: "Проверь" },
      { id: "r", kind: "reasoning", text: "Проверяю" },
      { id: "p", kind: "text", text: "Запущу тесты" },
      { id: "t", kind: "tool", tool: "shell", target: "npm test", status: "completed" },
      { id: "a", kind: "text", text: "Тесты прошли" },
      { id: "end", kind: "turn", seconds: 72 }
    ];
    const [{ agent, end }] = groupTurns(parts);
    expect(turnContent(agent, true).collapsed).toBe(false);
    const complete = turnContent(agent, false, end);
    expect(complete).toMatchObject({ actions: 1, seconds: 72, collapsed: true });
    expect(complete.work.map(part => part.id)).toEqual(["r", "p", "t"]);
    expect(complete.answer.map(part => part.text)).toEqual(["Тесты прошли"]);
  });

  it("отсчитывает 20 и 120 секунд от последнего токена и приостанавливает таймер", () => {
    vi.useFakeTimers({ now: 100 });
    try {
      let since: number | null = null;
      const timeout = vi.fn();
      const watchdog = new ModelWatchdog(value => { since = value; }, timeout);
      watchdog.wait();
      vi.advanceTimersByTime(19_999);
      expect(modelWaitState(since, Date.now())).toBe("waiting");
      vi.advanceTimersByTime(1);
      expect(modelWaitState(since, Date.now())).toBe("slow");
      watchdog.wait();
      expect(modelWaitState(since, Date.now())).toBe("waiting");
      vi.advanceTimersByTime(119_999);
      expect(timeout).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(modelWaitState(since, Date.now())).toBe("timeout");
      expect(timeout).toHaveBeenCalledWith(new Error(MODEL_TIMEOUT_MESSAGE));
      watchdog.wait();
      watchdog.pause();
      vi.advanceTimersByTime(120_000);
      expect(modelWaitState(since, Date.now())).toBe("idle");
      expect(timeout).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it("предпочитает быстрые модели с активным предложением без ключа и с инструментами", () => {
    const catalog = catalogSchema.parse(bundled);
    expect(defaultModel(catalog)?.id).toBe("ernie-5.5-flash-preview");
    for (const offer of catalog.offers) {
      if (offer.modelId === "ernie-5.5-flash-preview") offer.expiresAt = "2020-01-01T00:00:00Z";
    }
    expect(defaultModel(catalog)?.id).toBe("beam-free");
    const kilo = catalog.providers.find(provider => provider.id === "kilo")!;
    kilo.auth = { type: "manual_key" };
    expect(defaultModel(catalog)?.id).not.toBe("beam-free");
  });
});

describe("журнал хода без полотна", () => {
  it("склеивает подряд идущие одинаковые проверки и не трогает правки", () => {
    const glob = (id: string) => ({ id, kind: "tool" as const, tool: "glob", target: "*.html", status: "completed" as const });
    const edit = (id: string) => ({ id, kind: "tool" as const, tool: "edit", target: "index.html", status: "completed" as const,
      diff: { file: "index.html", status: "modified" as const, additions: 1, deletions: 0, patch: "" } });
    const merged = mergeRepeats([glob("a"), glob("b"), glob("c"), edit("d"), edit("e"), glob("f")]);
    expect(merged.map(part => part.id)).toEqual(["a", "d", "e", "f"]);
    expect("repeats" in merged[0] && merged[0].repeats).toBe(3);
    expect("repeats" in merged[3]).toBe(false);
  });

  it("строка с бегемотом показывает саму команду, без обёртки оболочки", () => {
    expect(commandLabel('cmd /c "npm -v"; pip --version')).toBe("npm -v; pip --version");
    expect(commandLabel("powershell -NoProfile -Command Get-ChildItem")).toBe("Get-ChildItem");
    expect(commandLabel("bash -lc 'npm test'")).toBe("npm test");
    expect(commandLabel("npm   run\n build")).toBe("npm run build");
    expect(commandLabel("node scripts/build.mjs --target web")).toBe("node scripts/build.mjs --target web");
    expect(commandLabel("x".repeat(80))).toHaveLength(48);
  });
});
