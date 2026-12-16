import { showFullLabelClass } from "../AccountCreateImport/ActiveAccountDisplay/showFullLabel";
import en from "@/locales/en/common.json";
import de from "@/locales/de/common.json";
import es from "@/locales/es/common.json";
import ru from "@/locales/ru/common.json";
import zhCN from "@/locales/zh-CN/common.json";

// The tier decides below which screen width only the icon shows, so that
// the address chip stays on one line with each language's word.
it.each([
  ["en", en.showFull, "max-[340px]:sr-only"],
  ["zh-CN", zhCN.showFull, "max-[340px]:sr-only"],
  ["es", es.showFull, "max-[380px]:sr-only"],
  ["de", de.showFull, "max-[420px]:sr-only"],
  ["ru", ru.showFull, "max-[420px]:sr-only"],
])(
  "hides the %s Show full word on phones too narrow for it",
  (_, label, tier) => {
    expect(showFullLabelClass(label)).toBe(tier);
  },
);
