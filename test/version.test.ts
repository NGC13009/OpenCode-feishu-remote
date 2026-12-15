import { expect, test } from "bun:test"
import pkg from "../package.json"
import { VERSION } from "../src/version"

test("插件版本直接来源于 package.json", () => {
  expect(VERSION).toBe(pkg.version)
})
