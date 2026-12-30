// 測試用的假行程。這個儲存庫是公開的，請不要放進真實地名或時間。
const at = (n) => ({ lat: 10 + n / 100, lng: 20 + n / 100 });
let n = 0;
const it = (id, name, kind, extra = {}) => ({ id, name, kind, ...at(n++), ...extra });

export const trip = (over = {}) => (n = 0, {
  format: 'trip-pack', schema: 1, title: '測試行程', generatedAt: 1000,
  sources: { year: 2001, maps: ['test-map'] }, stations: { 甲站: '甲', 乙站: '乙(丙県)' },
  days: [
    { date: '2001-01-05', items: [
      it('a1', '甲站', 'train', { time: '08:00' }), it('a2', '乙站', 'train', { time: '08:30' }), it('a3', '乙巴士站', 'bus', { time: '09:10' }),
      it('a4', '丙湖', 'place'), it('a5', '丁食堂', 'food', { time: '12:00', timeNote: '前' }),
      it('a6', '山麓', 'cable', { time: '13:00' }), it('a7', '山麓', 'place'), it('a8', '山頂', 'cable'), it('a9', '山頂', 'place'),
      it('a10', '戊社', 'place', { backup: true }),
    ] },
    { date: '2001-01-06', items: [it('b1', 'テスト橋', 'place'), it('b2', '己旅館', 'hotel')] },
  ],
  ...over,
});

const ICON = { train: '1718-000000', bus: '1532-000000', cable: '1586-000000', food: '1577-F9A825', hotel: '1602-A52714', place: '1899-0288D1' };
/** 和行程內容一致的地圖檔。 */
export const kml = (days) => `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>x</name>${days.map((d) => `
<Folder><name>${Number(d.date.slice(5, 7))}/${Number(d.date.slice(8))}</name>${d.items.map((i) => `
<Placemark><name>${i.name}${i.time ? `(${i.time}${i.timeNote || ''})` : ''}</name><styleUrl>#icon-${i.backup ? '1899-BDBDBD' : ICON[i.kind]}-nodesc</styleUrl>
<Point><coordinates> ${i.lng},${i.lat},0 </coordinates></Point></Placemark>`).join('')}</Folder>`).join('')}</Document></kml>`;
