// Source data only. Never change a user's file to guess which value they meant.
function location(text, offset) {
  const lines = text.slice(0, offset).split(/\r\n?|\n/);
  return '第 ' + lines.length + ' 行第 ' + (lines.at(-1).length + 1) + ' 欄';
}

function syntaxHint(text, error) {
  const position = error.message.match(/at position (\d+) \(line/);
  const unexpected = error.message.match(/^Unexpected token '(.)'/u)?.[1];
  let index = position ? Number(position[1]) : undefined;
  // Some Node errors give only the token. Don't point into a quoted description.
  if (index === undefined && unexpected && /[}\]，：０-９．－％%“”＋+]/u.test(unexpected)) {
    const outside = text.matchAll(/"(?:[^"\\]|\\.)*"|[^\s]/gu);
    for (const part of outside) {
      if (part[0] !== unexpected) continue;
      if (/[}\]]/.test(unexpected) && !/[,:]\s*$/.test(text.slice(0, part.index))) continue;
      index = part.index;
      break;
    }
  }
  const token = text[index] ?? unexpected;
  const where = index === undefined ? '' : location(text, index) + '附近，';
  const before = index === undefined ? '' : text.slice(0, index).trimEnd();
  if (error.message.includes('end of JSON') || index === text.length) return '檔案結尾不完整，請檢查有沒有漏填數值、右括號或引號。';
  if (token === '%' || token === '％') return where + '數值後面不能加百分號。請核對這個欄位的單位。';
  if (/[，：０-９．－]/u.test(token ?? '')) return where + '請把「' + token + '」改成半形「' + token.normalize('NFKC') + '」。';
  if (token === '+' || token === '＋') return where + '正數請直接填數字，不用加正號。';
  if (token === '“' || token === '”') return where + '文字要用半形雙引號 " 包住。';
  if (token === ']' || token === '}') {
    if (before.endsWith(',') || !position) return where + '請檢查「' + token + '」前面是否多了逗號或少填一個值。';
  }
  if (before.endsWith(':')) return where + '請檢查冒號後面的值，文字要用半形雙引號 " 包住。';
  if (error.message.startsWith("Expected ','")) return where + '請檢查前一項的結尾，兩項之間要用半形逗號 , 隔開。';
  if (error.message.startsWith("Expected ':'")) return where + '欄位名稱和數值之間要用半形冒號 : 隔開。';
  if (error.message.includes('control character')) return where + '文字內要換行請輸入 \\n。';
  return where + '請檢查半形雙引號、逗號與括號。' + error.message;
}

export function parseGameJson(file, text) {
  let data;
  try { data = JSON.parse(text); }
  catch (error) { throw new SyntaxError(file + ' 無法解析 JSON。' + syntaxHint(text, error)); }

  // JSON.parse silently keeps the last duplicate. After checking the syntax,
  // only object boundaries and quoted keys matter. Skip whole string values.
  const objects = [];
  for (const match of text.matchAll(/[{}]|"(?:[^"\\]|\\.)*"(\s*:)?/g)) {
    if (match[0] === '{') objects.push(new Map());
    else if (match[0] === '}') objects.pop();
    else if (match[1]) {
      const keys = objects.at(-1);
      const raw = match[0].slice(0, -match[1].length);
      const key = raw.includes('\\') ? JSON.parse(raw) : raw.slice(1, -1);
      if (keys.has(key)) {
        throw new SyntaxError(file + ' 的欄位「' + key + '」重複填寫。' +
          location(text, keys.get(key)) + ' 和' + location(text, match.index) + '，請核對數值，只保留正確的一項。');
      }
      keys.set(key, match.index);
    }
  }
  return data;
}
