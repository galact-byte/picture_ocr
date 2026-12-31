export interface AssetRow { name: string; category: string; line: number; ip: string }
const columns = {
  name: /^(?:资产|主机|系统|设备|材料|服务器|应用)?名称$|^主机名$|^name$/i,
  category: /^(资产分类|所属分类|分类|类别)$/,
  type: /^(设备类型|资产类型|类型|名称前缀)$/,
  ip: /^(?:[i丨l|]p(?:地址)?|地址|管理ip|ip地址段)$/i,
  count: /^(?:(?:设备|资产)?数量|台数|数目)(?:[（(]台[）)])?$/,
};
export function expand(input: string[][], fallback: string): AssetRow[] {
  const rows = input.map(row => row.map(cell => cell.trim()));
  const header = rows.findIndex(row => row.some(cell => Object.values(columns).some(re => re.test(cell))));
  const column = (key: keyof typeof columns) => rows[header]?.findIndex(cell => columns[key].test(cell)) ?? -1;
  const name = header < 0 ? 0 : column('name');
  const ip = header < 0 ? 1 : column('ip');
  const count = column('count'), type = column('type'), category = column('category');
  const reserved = new Set(rows.slice(header + 1).map(row => row[name]));
  const counters = new Map<string, number>();
  const result: AssetRow[] = [];
  for (let i = header + 1; i < rows.length; i++) {
    const row = rows[i];
    if (header >= 0 && rows[header].every((v,j) => v === row[j])) continue;
    if (!row.some(Boolean) || row.some(cell => /^(总计|合计|小计)[:：]?$/.test(cell))) continue;
    const label = row[name] || '', address = row[ip] || '';
    const amount = row[count] || '1';
    if (!label && !address && !row[type] && !row[count]) continue;
    if (!/^\d+$/.test(amount) || +amount < 1 || result.length + +amount > 2000) {
      throw new Error(`第 ${i + 1} 行数量无效。请填写正整数，每次最多导入 2000 项。`);
    }
    if (+amount > 1 && address) throw new Error(`第 ${i + 1} 行包含多个资产和一个 IP，请拆成明细。`);
    const prefix = label || row[type] || row[category] || fallback;
    for (let j = 0; j < +amount; j++) {
      let value = label;
      if (!label || +amount > 1) {
        let n = counters.get(prefix) ?? 0;
        do { value = `${prefix}${++n}`; } while (reserved.has(value));
        counters.set(prefix, n);
        reserved.add(value);
      }
      result.push({ name: value, category: row[category] || '', line: i + 1, ip: address });
    }
  }
  if (!result.length) throw new Error('没有可导入的资产，请检查名称、IP 或数量列。');
  return result;
}

export function fullName(row: AssetRow) {
  const name = row.name.trim(), ip = row.ip.trim();
  return !ip || name.endsWith(`（${ip}）`) || name.endsWith(`(${ip})`) ? name : `${name}（${ip}）`;
}
