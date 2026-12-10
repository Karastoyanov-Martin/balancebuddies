import { findSet18Version, mapSet18Icons, type DDragonChamp } from '../src/ui/icons';

describe('champion icon mapping (Riot Data Dragon)', () => {
  const json = {
    data: {
      a: { id: 'DA_18_Ahri', name: 'Ahri', image: { full: 'TFT18_Ahri_splash_centered_1.TFT_Set18.png' } },
      b: { id: 'DA_Cinderling18', name: 'Cinderling', image: { full: 'DA_Cinderling18.TFT_Set18.png' } },
      c: { id: 'DA_18_Lux_Fae', name: 'Lux (Fae)', image: { full: 'x.png' } },
      d: { id: 'TFT16_Ahri', name: 'Ahri', image: { full: 'old.png' } },
    },
  };
  const m = mapSet18Icons(json, '16.21.1');
  it('keeps Set 18 units only and skips Lux variants', () => {
    expect(Object.keys(m).sort()).toEqual(['Ahri', 'Cinderling']);
  });
  it('builds Data Dragon image URLs', () => {
    expect(m.Ahri).toBe('https://ddragon.leagueoflegends.com/cdn/16.21.1/img/tft-champion/TFT18_Ahri_splash_centered_1.TFT_Set18.png');
  });
});

describe('the Data Dragon version with Set 18', () => {
  // from 16.23.1 on, Data Dragon's champion list holds Set 19 only
  const set18 = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, k) => [`u${k}`, { id: `DA_Unit${k}18`, name: `Unit ${k}`, image: { full: `DA_Unit${k}18.TFT_Set18.png` } }])) as Record<string, DDragonChamp>;
  const set19 = { a: { id: 'DA_19_Ahri', name: 'Ahri', image: { full: 'DA_19_Ahri.TFT_Set19.png' } } };
  const lists: Record<string, { data: Record<string, DDragonChamp> }> = { '16.24.1': { data: set19 }, '16.23.1': { data: set19 }, '16.22.1': { data: set18(65) }, '16.21.1': { data: set18(65) } };
  const champions = async (v: string) => {
    if (!lists[v]) throw new Error('404');
    return lists[v];
  };
  it('walks back from the newest version to the first one that still has Set 18', async () => {
    const asked: string[] = [];
    const found = await findSet18Version(['16.24.1', '16.23.1', '16.22.1', '16.21.1'], async (v) => (asked.push(v), champions(v)));
    expect(found?.version).toBe('16.22.1');
    expect(Object.keys(found!.urls)).toHaveLength(65);
    expect(asked).toEqual(['16.24.1', '16.23.1', '16.22.1']);
  });
  it('tries the version found before first, and gives up when no version has Set 18', async () => {
    const asked: string[] = [];
    expect((await findSet18Version(['16.24.1', '16.23.1', '16.22.1'], async (v) => (asked.push(v), champions(v)), '16.22.1'))?.version).toBe('16.22.1');
    expect(asked).toEqual(['16.22.1']);
    expect(await findSet18Version(['16.24.1', '16.23.1'], champions)).toBeNull();
  });
});
