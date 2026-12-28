import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "@jest/globals";
import { proofPageLeftovers, withoutProofPage } from "@/config/embeddedOmissions";
import { ROUTES } from "@/router/routes";
import { isRecord } from "@/utils/guards";

const source = join(__dirname, "..", "..");
const locales = readdirSync(join(source, "locales"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map(({ name }) => name);

function read(...path: string[]) {
  const id = join(source, ...path);
  return { id, code: readFileSync(id, "utf8") };
}

function texts(json: string | null): Record<string, unknown> {
  const parsed: unknown = JSON.parse(json ?? "null");
  if (!isRecord(parsed)) throw new Error("not a catalog");
  return parsed;
}

describe("the Proof page in the app-shipped document", () => {
  it("is a way to Home that imports nothing of the page", () => {
    const { id, code } = read("components", "Core", "Body", "Proof", "Proof.tsx");
    const imports = (text: string | null) =>
      [...(text ?? "").matchAll(/from "([^"]+)"/g)].map((match) => match[1]);
    expect(imports(code)).toContain("./proofDesk");
    const left = withoutProofPage(id, code);
    expect(imports(left)).toEqual(["react", "react-router"]);
    expect(left).toContain(`{ to: "${ROUTES.HOME}", replace: true }`);
  });

  it.each(locales)("leaves no text of its own in the catalogs (%s)", (language) => {
    const page = read("locales", language, "proof.json");
    expect(withoutProofPage(page.id, page.code)).toBe("{}");

    const common = read("locales", language, "common.json");
    const { proof, proofHint, logoutRemovesSealedFiles, ...others } = texts(common.code);
    for (const text of [proof, proofHint, logoutRemovesSealedFiles]) expect(text).toBeTruthy();
    expect(texts(withoutProofPage(common.id, common.code))).toEqual(others);
  });

  it("stops at a catalog whose texts were renamed", () => {
    expect(() =>
      withoutProofPage("/wallet/src/locales/en/common.json", '{"proof":"Proof","proofHint":"Hint"}'),
    ).toThrow("logoutRemovesSealedFiles");
  });

  it("leaves every other module as it is", () => {
    for (const id of [
      "/wallet/src/locales/en/home.json",
      "/wallet/src/locales/en/index.ts",
      "/wallet/src/components/Core/Body/Proof/ProofFile.tsx",
      "/wallet/node_modules/some-package/common.json",
    ])
      expect(withoutProofPage(id, "{}")).toBeNull();
  });
});

describe("what a finished document still carries of the page", () => {
  const catalogs = locales.map((language) => read("locales", language, "proof.json").code);

  it("finds its name and a sentence of any language", () => {
    expect(proofPageLeftovers("<script>const a='MyQRLProof'</script>", catalogs)).toEqual(["MyQRLProof"]);
    for (const catalog of catalogs) {
      const sentence = Object.values(texts(catalog)).find(
        (text): text is string => typeof text === "string" && text.length >= 40,
      );
      expect(sentence).toBeTruthy();
      expect(proofPageLeftovers(`<p>${sentence ?? ""}</p>`, catalogs)).toEqual([sentence]);
    }
  });

  it("finds nothing in a document without the page", () => {
    expect(proofPageLeftovers("<p>Your tokens and collectibles</p>", catalogs)).toEqual([]);
  });
});
