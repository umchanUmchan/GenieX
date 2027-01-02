import { expect, it } from "vitest";
import { koreanNames, namesThingsFirst, withNames } from "./pictureNames";

const korean = (list: string) => koreanNames(list).map(([, name]) => name);

it("finds the Korean names in the order they were seen, in the plural too", () => {
  expect(korean("Great white shark, ocean, sailboats")).toEqual(["상어", "돛단배"]);
  expect(korean("strawberries, wolves, geese, ostriches, butterflies, scissors, foxes")).toEqual(["딸기", "늑대", "기러기", "타조", "나비", "가위", "여우"]);
  expect(korean("")).toEqual([]);
  expect(korean("sky, water, man")).toEqual([]);
});

it("takes the longest name, and no part of another word", () => {
  expect(korean("polar bear")).toEqual(["북극곰"]);
  expect(korean("teddy bear, hot dog, sea lion, lily of the valley")).toEqual(["곰 인형", "핫도그", "바다사자", "은방울꽃"]);
  expect(korean("lionfish, bearing, catalog, scarfed")).toEqual([]);
  // A name does not go on over a comma.
  expect(korean("polar, bear")).toEqual(["곰"]);
});

it("gives no name where the word can mean something else", () => {
  expect(korean("Volkswagen Beetle, cricket match, kite, calf")).toEqual([]);
  expect(korean("Apple laptop, wax seal, Puma logo, flag of Turkey")).toEqual([]);
  expect(korean("salmon pink dress, lime green wall")).toEqual([]);
  // The usual meaning still gets its name.
  expect(korean("green apple, seals, roast turkey")).toEqual(["사과", "물범", "칠면조"]);
});

it("knows the names of two words that mean something else than one of them", () => {
  expect(korean("sea otter, whale shark, elephant seal, prairie dog, zebra crossing")).toEqual(["해달", "고래상어", "코끼리물범", "프레리도그", "횡단보도"]);
});

it("has one Korean name for every word of the list", () => {
  expect(korean("coral reef, shark, whale")).toEqual(["산호초", "상어", "고래"]);
  for (const name of korean("tiger, school bus, merry-go-round, high-speed train")) expect(name).toMatch(/^[가-힣][가-힣 ]*$/);
});

it("gives the names before the question", () => {
  expect(withNames("뭐야?", koreanNames("tiger, grass"))).toBe("(사진 속 이름: tiger 호랑이)\n\n뭐야?");
});

it("is for Korean questions to Qwen3.5 4B on the x64 engine", () => {
  const model = "local-gguf/Qwen3.5-4B-Q4_0.gguf";
  expect(namesThingsFirst("x64", model, "이게 뭐야?")).toBe(true);
  expect(namesThingsFirst("x64", model, "What is this?")).toBe(false);
  expect(namesThingsFirst("wos", model, "이게 뭐야?")).toBe(false);
  expect(namesThingsFirst("x64", "local-gguf/Qwen3-VL-2B-Instruct-Q4_0.gguf", "이게 뭐야?")).toBe(false);
});
