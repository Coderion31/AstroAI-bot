"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const search = require("../lib/astro-search.cjs");

test("clipSentences: текст заканчивается целым предложением, а не многоточием", () => {
  const sentence = "Это законченное предложение для проверки обрезки текста. ";
  const text = sentence.repeat(12).trim();
  const cut = search.clipSentences(text, 200);
  assert.ok(cut.length <= 200);
  assert.ok(text.startsWith(cut));
  assert.match(cut, /\.$/);
  assert.ok(!cut.includes("…"));

  assert.equal(search.clipSentences("Короткий текст.", 100), "Короткий текст.");
  assert.equal(search.clipSentences("", 100), "");
});

test("clipSentences: не режет на сокращениях (т. е., т. д., г., инициалы)", () => {
  const text = "Это т. е. пример с сокращениями и т. д. Продолжение идёт дальше без остановки.";
  const cut = search.clipSentences(text, 60);
  assert.ok(!cut.endsWith("т."));
  assert.ok(!cut.endsWith("д."));
  // Первое законченное предложение здесь одно — оно укладывается почти целиком.
  assert.equal(cut, text);

  const long = "Он жил в г. Москве и писал письма. " + "Следующее предложение длинное-длинное и не влезает в лимит. ".repeat(5);
  const cut2 = search.clipSentences(long, 120);
  assert.match(cut2, /\.$/);
  assert.ok(!/(^|[\s(])[А-Яа-яЁёA-Za-z]\.$/.test(cut2), "не должно заканчиваться на сокращении");
  assert.ok(cut2.includes("г. Москве"));
});

test("clipSentences: без знаков препинания режет по слову и не ставит многоточие", () => {
  const cut = search.clipSentences("длинный текст без знаков препинания который нужно аккуратно обрезать", 30);
  assert.ok(cut.length <= 31);
  assert.match(cut, /\.$/);
  assert.ok(!cut.includes("…"));
  assert.ok(!/\s\.$/.test(cut));
});

test("clipWords: подпись без многоточия по границе слова", () => {
  const cut = search.clipWords("Очень длинный заголовок статьи который не помещается в лимит", 30);
  assert.ok(cut.length <= 30);
  assert.ok(!cut.includes("…"));
  assert.ok(!/\s$/.test(cut));
  assert.equal(search.clipWords("Коротко", 30), "Коротко");
});

test("formatSearchMessage: при найденной информации из Википедии нет плашки веб-выдачи, источники остаются", () => {
  const longExtract = [
    "Не́бо — часть планеты, видимая глазу наблюдателя.",
    "Оно состоит из слоёв атмосферы разной плотности.",
    "Днём небо кажется голубым из-за рассеяния света."
  ].join(" ");
  const data = {
    query: "Почему небо голубое?",
    ddg: null,
    wiki: { lang: "ru", title: "Небо", link: "https://ru.wikipedia.org/wiki/Небо", extract: longExtract },
    results: [],
    sources: ["Википедия"]
  };
  const msg = search.formatSearchMessage(data);
  assert.match(msg, /📖 <b>Кратко<\/b> <i>\(Википедия\)<\/i>:/);
  assert.doesNotMatch(msg, /Веб-выдача/);
  assert.doesNotMatch(msg, /не вернули результатов/);
  assert.match(msg, /📚 <a href="https:\/\/ru\.wikipedia\.org\/wiki\/Небо">Википедия: Небо<\/a>/);
  assert.match(msg, /— <i>Источники: Википедия<\/i>/);
  assert.ok(!msg.includes("…"));
  const summary = msg.match(/📖 <b>Кратко<\/b> <i>\(Википедия\)<\/i>:\n([\s\S]*?)\n\n📚/);
  assert.ok(summary, "блок краткого содержания на месте");
  assert.equal(summary[1], longExtract);
});

test("stripWikiSections: служебные заголовки «== … ==» не попадают в текст", () => {
  const raw = "Пушкин — поэт. == Биография == === Происхождение === Предки поэта.\n== Примечания ==\nТекст.\n";
  const clean = search.stripWikiSections(raw);
  assert.ok(!clean.includes("=="));
  assert.ok(clean.includes("Пушкин — поэт."));
  assert.ok(clean.includes("Предки поэта."));
});

test("formatSearchMessage: длинная справка из Википедии сокращается до 3–5 предложений и заканчивается целым предложением", () => {
  const sentences = [
    "Гравита́ция — универсальное фундаментальное взаимодействие в природе.",
    "В рамках классической механики объясняется законом всемирного тяготения Ньютона.",
    "Этот закон был сформулирован в тысяча шестьсот восемьдесят седьмом году.",
    "Согласно общей теории относительности тяготение описывается кривизной пространства-времени.",
    "Эффекты гравитации заметны на самых разных масштабах — от планет до галактик.",
    "Гравитация удерживает атмосферу и формирует орбиты планет.",
    "Силы гравитации действуют между всеми телами, обладающими массой.",
    "В микромире гравитация пренебрежимо слаба по сравнению с электромагнетизмом."
  ];
  const extract = sentences.join(" ");
  const data = {
    query: "Гравитация",
    ddg: null,
    wiki: { lang: "ru", title: "Гравитация", link: "https://ru.wikipedia.org/wiki/Гравитация", extract },
    results: [],
    sources: ["Википедия"]
  };
  const msg = search.formatSearchMessage(data);
  assert.ok(!msg.includes("…"), "многоточия в сообщении нет");
  const summary = msg.match(/📖 <b>Кратко<\/b> <i>\(Википедия\)<\/i>:\n([\s\S]*?)\n\n📚/);
  assert.ok(summary);
  const text = summary[1];
  const list = search.splitSentences(text);
  assert.ok(list.length >= 3 && list.length <= 5, "3–5 предложений: " + list.length);
  assert.ok(text.length <= 900, "коротко, а не 1500 знаков: " + text.length);
  assert.match(text, /[.!?]$/);
  assert.ok(list.every(s => sentences.includes(s)), "только целые исходные предложения");
  assert.ok(!text.includes("Микромир"), "хвост статьи не попадает");
});

test("formatSearchMessage: в ответе нет «Результатов из интернета» и плашки «Веб-выдача», источники остаются", () => {
  const sentences = [
    "Александр Сергеевич Пушкин — русский поэт, драматург и прозаик, заложивший основы русского реалистического направления.",
    "Он является одним из самых авторитетных литературных деятелей первой трети XIX века.",
    "Ещё при жизни Пушкина сложилась его репутация величайшего национального русского поэта.",
    "Пушкин рассматривается как основоположник современного русского литературного языка.",
    "Прадед поэта был сержантом гвардии.",
    "Дед, Лев Александрович, был полковником артиллерии."
  ];
  const extract = sentences.join(" ");
  const data = {
    query: "Пушкин",
    ddg: null,
    wiki: { lang: "ru", title: "Пушкин, Александр Сергеевич", link: "https://ru.wikipedia.org/wiki/Пушкин,_Александр_Сергеевич", extract },
    results: [{ url: "https://example.org/1", title: "Статья про Пушкина", snippet: "Сниппет статьи про Пушкина." }],
    sources: ["DuckDuckGo", "Википедия"]
  };
  const msg = search.formatSearchMessage(data);
  assert.doesNotMatch(msg, /Результаты из интернета/);
  assert.doesNotMatch(msg, /Веб-выдача/);
  assert.doesNotMatch(msg, /example\.org/);
  assert.match(msg, /— <i>Источники: DuckDuckGo, Википедия<\/i>/);
  assert.match(msg, /📚 <a href="https:\/\/ru\.wikipedia\.org\/wiki\/Пушкин,_Александр_Сергеевич">Википедия: /);
  const summary = msg.match(/📖 <b>Кратко<\/b> <i>\(Википедия\)<\/i>:\n([\s\S]*?)\n\n📚/);
  assert.ok(summary);
  const list = search.splitSentences(summary[1]);
  assert.ok(list.length >= 3 && list.length <= 5, "3–5 предложений");
  // Факты про родственников не выводятся отдельными пунктами: они склеены в хвост
  // основной фразы, а не висят самостоятельными «Дед…»/«Прадед…» в конце.
  assert.ok(!list.some(s => /^(?:Дед|Прадед)\b/.test(s)), "нет отдельных предложений про родственников");
  assert.ok(!msg.includes("…"));
});

test("pickSentences: минимум 3 предложения, максимум 5, в пределах лимита знаков", () => {
  const sentences = [
    "Первое предложение короткое.",
    "Второе предложение тоже короткое.",
    "Третье предложение добавляет немного деталей.",
    "Четвёртое предложение рассказывает о событиях.",
    "Пятое предложение завершает краткое описание.",
    "Шестое предложение продолжает рассказ и немного длиннее остальных, чтобы набрать объём.",
    "Седьмое предложение — ещё больше подробностей, которые уже не помещаются в лимит целиком.",
    "Восьмое предложение точно не попадает в итоговый текст."
  ];
  const picked = search.pickSentences(sentences.join(" "), 3, 400, 5);
  const pickedList = search.splitSentences(picked);
  assert.ok(pickedList.length >= 3);
  assert.ok(picked.length <= 460);
  assert.ok(!picked.includes("…"));
  assert.match(picked, /[.!?]$/);
  assert.ok(pickedList.every(s => sentences.includes(s)), "только целые исходные предложения");
  assert.ok(!picked.includes("Восьмое предложение"));

  // Лимит по количеству предложений: не больше 5 даже при длинном тексте.
  const many = sentences.join(" ");
  assert.ok(search.splitSentences(search.pickSentences(many, 3, 5000, 5)).length <= 5);
});

test("pickSentences: обрывки-«продолжения» (строчная буква, короткие куски) приклеиваются к фразе", () => {
  const text = [
    "Москва — столица России, город федерального значения.",
    "РСФСР и СССР. город-герой и крупнейший мегаполис страны.",
    "Расположена на западе России, на реке Москве."
  ].join(" ");
  const picked = search.pickSentences(text, 3, 1000);
  const list = search.splitSentences(picked);
  assert.ok(list.length >= 2);
  assert.ok(picked.includes("город-герой и крупнейший мегаполис страны."));
  assert.ok(!picked.includes("…"));
  assert.match(picked, /[.!?]$/);
});

test("splitSentences: не рвёт фразу на «№ 21» и сокращениях", () => {
  // «№ 21.» не завершает предложение: кусок «План нападения…» остаётся с первой фразой.
  const text = "Директива № 21. План нападения был утверждён 18 декабря 1940 года. Он предусматривал блицкриг.";
  const list = search.splitSentences(text);
  assert.equal(list.length, 2);
  assert.equal(list[0], "Директива № 21. План нападения был утверждён 18 декабря 1940 года.");
  assert.equal(list[1], "Он предусматривал блицкриг.");

  // «т. е.» и «т. д.» — не конец предложения; фраза остаётся целой.
  const abbr = search.splitSentences("Это т. е. пример с сокращениями и т. д. Продолжение идёт дальше.");
  assert.equal(abbr.length, 1);
  assert.equal(abbr[0], "Это т. е. пример с сокращениями и т. д. Продолжение идёт дальше.");

  const normal = search.splitSentences("Город вырос за несколько веков. Теперь это мегаполис второго порядка.");
  assert.equal(normal.length, 2);
  assert.equal(normal[0], "Город вырос за несколько веков.");
});

test("formatSearchMessage: ответ DuckDuckGo без веб-результатов — без плашки веб-выдачи", () => {
  const data = {
    query: "Python",
    ddg: { heading: "Python", abstract: "Python — высокоуровневый язык программирования общего назначения.", url: "https://duckduckgo.com/Python" },
    wiki: null,
    results: [],
    sources: ["DuckDuckGo Instant Answer"]
  };
  const msg = search.formatSearchMessage(data);
  assert.match(msg, /Кратко<\/b> <i>\(DuckDuckGo\)<\/i>:/);
  assert.doesNotMatch(msg, /Веб-выдача/);
  assert.match(msg, /Подробнее \(DuckDuckGo\)/);
  assert.match(msg, /Источники: DuckDuckGo Instant Answer/);
});

test("formatSearchMessage: пустая выдача — без плашки «Веб-выдача» и без «Результатов из интернета»", () => {
  const data = { query: "нечто", ddg: null, wiki: null, results: [], sources: [] };
  const msg = search.formatSearchMessage(data);
  assert.doesNotMatch(msg, /Веб-выдача/);
  assert.doesNotMatch(msg, /Результаты из интернета/);
  assert.doesNotMatch(msg, /не вернули результатов/);
  assert.match(msg, /AstroAI Search/);
  assert.equal(data.results.length, 0);
});

test("formatSearchMessage: результаты поиска в ответ не выводятся, но попадают в строку источников", () => {
  const data = {
    query: "космос",
    ddg: null,
    wiki: null,
    results: [{
      url: "https://example.org/space",
      title: "Очень длинный заголовок статьи про космос который не помещается в лимит и режется",
      snippet: "Космос — пространство за пределами атмосферы Земли. Далее идёт ещё очень много текста."
    }],
    sources: []
  };
  const msg = search.formatSearchMessage(data);
  assert.doesNotMatch(msg, /Результаты из интернета/);
  assert.doesNotMatch(msg, /example\.org/);
  assert.doesNotMatch(msg, /Очень длинный заголовок/);
  assert.match(msg, /Источники: Поиск в интернете/);
  assert.ok(!msg.includes("…"));

  // Если источники уже названы (DuckDuckGo и т. п.) — дубликат не добавляется.
  const msg2 = search.formatSearchMessage(Object.assign({}, data, { sources: ["DuckDuckGo"] }));
  assert.match(msg2, /Источники: DuckDuckGo<\/i>/);
  assert.doesNotMatch(msg2, /Поиск в интернете/);
  assert.equal(search.buildSourcesLine({ sources: ["Википедия"] }, true), "Википедия, Поиск в интернете");
  assert.equal(search.buildSourcesLine({ sources: ["Bing", "Википедия"] }, true), "Bing, Википедия");
  assert.equal(search.buildSourcesLine({ sources: [] }, false), "");
});
