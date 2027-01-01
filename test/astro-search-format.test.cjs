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

test("formatSearchMessage: длинная справка из Википедии обрезается на целом предложении", () => {
  const sentences = [
    "Гравита́ция — универсальное фундаментальное взаимодействие в природе.",
    "В рамках классической механики объясняется законом всемирного тяготения Ньютона.",
    "Этот закон был сформулирован в тысяча шестьсот восемьдесят седьмом году.",
    "Согласно общей теории относительности тяготение описывается кривизной пространства-времени.",
    "Эффекты гравитации заметны на самых разных масштабах — от планет до галактик."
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
  assert.ok(text.length <= 1500);
  assert.equal(text, extract);
  assert.match(text, /[.!?]$/);
});

test("formatSearchMessage: справка из Википедии показывается целиком, а не 1–2 предложениями", () => {
  const sentences = [
    "Александр Сергеевич Пушкин — русский поэт, драматург и прозаик, заложивший основы русского реалистического направления.",
    "Он является одним из самых авторитетных литературных деятелей первой трети XIX века.",
    "Ещё при жизни Пушкина сложилась его репутация величайшего национального русского поэта.",
    "Пушкин рассматривается как основоположник современного русского литературного языка.",
    "Он родился в Москве 6 июня 1799 года и учился в Царскосельском лицее.",
    "Первые стихотворения Пушкина были опубликованы в 1814 году, когда ему было пятнадцать лет.",
    "Погиб поэт на дуэли с Жоржем Дантесом в 1837 году."
  ];
  const extract = sentences.join(" ");
  const data = {
    query: "Пушкин",
    ddg: null,
    wiki: { lang: "ru", title: "Пушкин, Александр Сергеевич", link: "https://ru.wikipedia.org/wiki/Пушкин,_Александр_Сергеевич", extract },
    results: [],
    sources: ["Википедия"]
  };
  const msg = search.formatSearchMessage(data);
  const summary = msg.match(/📖 <b>Кратко<\/b> <i>\(Википедия\)<\/i>:\n([\s\S]*?)\n\n📚/);
  assert.ok(summary);
  assert.equal(summary[1], extract);
  assert.ok(search.splitSentences(summary[1]).length >= 5);
  assert.ok(!msg.includes("…"));
  assert.doesNotMatch(msg, /Веб-выдача/);
});

test("pickSentences: минимум 5 предложений, затем режет по целому предложению в пределах лимита", () => {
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
  const picked = search.pickSentences(sentences.join(" "), 5, 400);
  const pickedList = search.splitSentences(picked);
  assert.ok(pickedList.length >= 5);
  assert.ok(picked.length <= 400);
  assert.ok(!picked.includes("…"));
  assert.match(picked, /[.!?]$/);
  assert.ok(pickedList.every(s => sentences.includes(s)), "только целые исходные предложения");
  assert.ok(!picked.includes("Восьмое предложение"));
});

test("pickSentences: убирает обрывки и склеивает хвосты «Город-герой.»", () => {
  const text = [
    "Москва — столица России, город федерального значения.",
    "РСФСР и СССР. Город-герой. В Москве находятся федеральные органы государственной власти России.",
    "Расположена на западе России, на реке Москве."
  ].join(" ");
  const picked = search.pickSentences(text, 3, 1000);
  const list = search.splitSentences(picked);
  assert.ok(list.length >= 3);
  assert.ok(picked.includes("СССР. Город-герой."));
  assert.ok(list.every(s => s.length >= 20), "коротких обрывков нет");
  assert.ok(!picked.includes("…"));
});

test("splitSentences: не рвёт фразу на «№ 21» и сокращениях", () => {
  // «т. е.», «№ 21.» и «т. д.» — не конец предложения; фраза остаётся целой.
  const text = "Директива № 21. План нападения был утверждён 18 декабря 1940 года. Он предусматривал блицкриг.";
  const list = search.splitSentences(text);
  assert.equal(list.length, 1);
  assert.equal(list[0], text);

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

test("formatSearchMessage: пустая выдача без справки по-прежнему сообщает, что поисковики ничего не вернули", () => {
  const data = { query: "нечто", ddg: null, wiki: null, results: [], sources: [] };
  const msg = search.formatSearchMessage(data);
  assert.match(msg, /Веб-выдача/);
  assert.match(msg, /не вернули результатов/);
  assert.equal(data.results.length, 0);
});

test("formatSearchMessage: сниппеты и заголовки результатов не обрываются многоточием", () => {
  const data = {
    query: "космос",
    ddg: null,
    wiki: null,
    results: [{
      url: "https://example.org/space",
      title: "Очень длинный заголовок статьи про космос который не помещается в лимит и режется",
      snippet: "Космос — пространство за пределами атмосферы Земли. Далее идёт ещё очень много текста, который не помещается в лимит сниппета и должен обрезаться по целому предложению."
    }],
    sources: ["DuckDuckGo"]
  };
  const msg = search.formatSearchMessage(data);
  assert.match(msg, /Результаты из интернета/);
  assert.ok(!msg.includes("…"));
  assert.match(msg, /Космос — пространство за пределами атмосферы Земли\./);
});
