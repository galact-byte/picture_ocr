import JSZip from 'jszip';

const elements = (node: Document | Element, tag: string) => Array.from(node.getElementsByTagNameNS('*', tag));
const text = (node: Element) => elements(node, 't').map(t => t.textContent).join('');

export async function readOffice(file: File) {
  const zip = await JSZip.loadAsync(file);
  let remaining = 20 * 1024 * 1024;
  async function xml(path: string) {
    const part = zip.file(path);
    if (!part) throw new Error('缺少表格数据，请检查文件格式。');
    const source = await new Promise<string>((resolve, reject) => {
      // JSZip 的浏览器流接口没有在 ZipObject 类型中声明。
      const entry = part as typeof part & { internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array> };
      const stream = entry.internalStream('uint8array');
      const decoder = new TextDecoder();
      let data = '';
      stream.on('data', chunk => {
        remaining -= chunk.length;
        if (remaining < 0) { stream.pause(); reject(new Error('表格内容过大，请拆分导入。')); return; }
        data += decoder.decode(chunk, { stream: true });
      }).on('error', reject).on('end', () => resolve(data + decoder.decode())).resume();
    });
    if (/<!DOCTYPE/i.test(source)) throw new Error('不支持此文档格式。');
    const doc = new DOMParser().parseFromString(source, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('表格内容损坏。');
    return doc;
  }
  if (/\.docx$/i.test(file.name)) {
    return elements(await xml('word/document.xml'), 'tr').map(row => elements(row, 'tc').map(text));
  }
  const strings = zip.file('xl/sharedStrings.xml') ? elements(await xml('xl/sharedStrings.xml'), 'si').map(text) : [];
  const sheet = await xml('xl/worksheets/sheet1.xml');
  return elements(sheet, 'row').map(row => {
    const fields: string[] = [];
    for (const cell of elements(row, 'c')) {
      const ref = cell.getAttribute('r')?.match(/^[A-Z]+/)?.[0];
      const idx = ref ? [...ref].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1 : fields.length;
      if (idx > 255) continue;
      const value = elements(cell, 'v')[0]?.textContent || '';
      const kind = cell.getAttribute('t');
      fields[idx] = kind === 's' ? strings[Number(value)] || '' : kind === 'inlineStr' ? text(cell) : value;
    }
    return fields;
  });
}

export async function exportSheet(category: string, names: string[]) {
  const zip = new JSZip();
  const ns = 'http://schemas.openxmlformats.org';
  const rel = `${ns}/officeDocument/2006/relationships`;
  const main = `${ns}/spreadsheetml/2006/main`;
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  zip.file('[Content_Types].xml', `<Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="${mime}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${mime}.worksheet+xml"/></Types>`);
  const link = (type: string, target: string) => `<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/${type}" Target="${target}"/></Relationships>`;
  zip.file('_rels/.rels', link('officeDocument', 'xl/workbook.xml'));
  zip.file('xl/_rels/workbook.xml.rels', link('worksheet', 'worksheets/sheet1.xml'));
  zip.file('xl/workbook.xml', `<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="资产清单" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const rows = [['分类','资产名称'], ...names.map(name => [category, name])].map((row, i) =>
    `<row r="${i+1}">${row.map((s,j) => `<c r="${'AB'[j]}${i+1}" t="inlineStr"><is><t xml:space="preserve">${escape(s)}</t></is></c>`).join('')}</row>`);
  zip.file('xl/worksheets/sheet1.xml', `<worksheet xmlns="${main}"><cols><col min="1" max="1" width="24" customWidth="1"/><col min="2" max="2" width="52" customWidth="1"/></cols><sheetData>${rows.join('')}</sheetData></worksheet>`);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(await zip.generateAsync({type:'blob', mimeType: `${mime}.sheet`}));
  a.download = `${category.replace(/[\\/:*?"<>|]/g, '_')}-资产清单.xlsx`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
