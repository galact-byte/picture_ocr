interface Word { text: string; x: number; y: number; w: number; h: number }
declare global { interface Window { assetOcr?: (bytes: Uint8Array) => Promise<string> } }

export async function imageRows(file: File) {
  let words: Word[];
  try {
    // 小字号中的点和数字容易粘连，先在本机放大再识别。
    const bitmap = await createImageBitmap(file);
    let input: Blob = file;
    try {
      const longest = Math.max(bitmap.width, bitmap.height);
      if (longest < 1500 || longest > 4000) {
        const scale = longest > 4000 ? 4000 / longest : Math.min(2, 1500 / longest);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(bitmap.width * scale);
        canvas.height = Math.round(bitmap.height * scale);
        const ctx = canvas.getContext('2d')!;
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const scaled = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve));
        if (scaled && scaled.size <= 10485760) input = scaled;
      }
    } finally { bitmap.close(); }
    let encoded: string;
    if (window.assetOcr) encoded = await window.assetOcr(new Uint8Array(await input.arrayBuffer()));
    else {
      if (!['localhost', '127.0.0.1'].includes(location.hostname)) throw new Error();
      const response = await fetch('/api/control/asset-ocr', {method:'POST', headers:{'X-Evidence-Control':'1'}, body:input, signal:AbortSignal.timeout(30000)});
      if (!response.ok) throw new Error();
      encoded = (await response.json()).words;
    }
    words = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(encoded), c => c.charCodeAt(0))));
    if (!Array.isArray(words) || !words.length || words.some(w => typeof w.text !== 'string' || ![w.x,w.y,w.h,w.w].every(Number.isFinite))) throw new Error();
  } catch {
    throw new Error('无法识别图片，请用 Windows 客户端或本机 Web 版，检查简体中文识别组件，或改用表格粘贴。');
  }
  // OCR 可能按列返回文字；按中心线重组，保留基线附近的小数点。
  const center = (w: Word) => w.y + w.h / 2;
  const lines: Word[][] = [];
  for (const word of words.sort((a,b) => center(a) - center(b))) {
    const last = lines[lines.length - 1];
    if (!last || center(word) - center(last[0]) > Math.max(last[0].h, word.h) * .75) lines.push([word]);
    else last.push(word);
  }
  return lines.map(line => {
    const cells = [''];
    let prev: Word | undefined;
    for (const word of line.sort((a,b) => a.x - b.x)) {
      if (prev && word.x - prev.x - prev.w > Math.max(prev.h, word.h) * .9) cells.push('');
      cells[cells.length-1] += word.text.replace(/．/g, '.');
      prev = word;
    }
    return cells.map(cell => {
      // 仅在四段数字可组成 IPv4 时纠正 OCR 的全角标点和间隔点。
      const parts = cell.split(/[.·•,，。．、]/);
      return parts.length === 4 && parts.every(v => /^\d{1,3}$/.test(v) && Number(v) <= 255) ? parts.join('.') : cell;
    });
  });
}
