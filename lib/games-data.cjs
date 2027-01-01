"use strict";

// Обратная совместимость для старых импортов.
const fs = require("node:fs");
const path = require("node:path");

function readJsonArray(fileName) {
  const filePath = path.join(__dirname, "..", "data", fileName);
  const value = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (!Array.isArray(value)) throw new Error(fileName + " должен содержать массив");
  return value;
}

module.exports = {
  CITIES: readJsonArray("cities.json"),
  WORDS: readJsonArray("words.json")
};
