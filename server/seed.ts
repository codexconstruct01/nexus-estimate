import { get, run } from './db.ts';

/** Sample data so a fresh install has something to explore. All companies and rates are fictional placeholders. */
export function seedIfEmpty() {
  if ((get<{ n: number }>('SELECT COUNT(*) AS n FROM pricing_items')?.n ?? 0) === 0) {
    const items: [string, string, string, number, number, string][] = [
      ['03', 'Slab on Grade 4"', 'SF', 4.6, 3.9, 'history'],
      ['03', 'Footings - Strip', 'LF', 24, 18, 'history'],
      ['03', 'Concrete Wall 8"', 'SF', 11, 14, 'market'],
      ['04', 'CMU 8" Block Wall', 'SF', 9.5, 10.5, 'history'],
      ['05', 'Structural Steel W-Shape', 'LB', 1.9, 1.3, 'market'],
      ['06', 'Wood Stud Wall 2x4 @16" OC', 'SF', 2.1, 2.4, 'history'],
      ['07', 'Batt Insulation R-13', 'SF', 0.55, 0.45, 'history'],
      ['07', 'Batt Insulation R-19', 'SF', 0.8, 0.5, 'history'],
      ['07', 'Sound Attenuation Batt 3-1/2"', 'SF', 0.6, 0.45, 'history'],
      ['07', 'Blown Insulation R-38', 'SF', 1.1, 0.4, 'market'],
      ['07', 'Fluid-Applied Air Barrier', 'SF', 2.2, 1.8, 'market'],
      ['09', 'Drywall 5/8" Type X', 'SF', 1.35, 2.4, 'history'],
      ['09', 'Acoustic Ceiling Tile', 'SF', 3.1, 3.1, 'history'],
      ['09', 'Interior Paint 2 Coats', 'SF', 0.35, 1.15, 'history'],
      ['09', 'LVT Flooring', 'SF', 4.2, 2.3, 'market'],
      ['22', 'Plumbing Fixture Rough-In', 'EA', 320, 480, 'market'],
      ['23', 'Supply Diffuser', 'EA', 95, 85, 'market'],
      ['26', 'Duplex Receptacle', 'EA', 28, 62, 'history'],
    ];
    for (const [division, description, unit, m, l, source] of items) {
      run('INSERT INTO pricing_items (division, description, unit, material_rate, labor_rate, source) VALUES (?, ?, ?, ?, ?, ?)', division, description, unit, m, l, source);
    }
  }

  if ((get<{ n: number }>('SELECT COUNT(*) AS n FROM subs')?.n ?? 0) === 0) {
    const subs: [string, string, string, string, number][] = [
      ['Northline Electric (sample)', 'Electrical', 'Dallas', 'TX', 5],
      ['Copperleaf Electrical (sample)', 'Electrical', 'Fort Worth', 'TX', 4],
      ['Voltage Works (sample)', 'Electrical', 'Plano', 'TX', 4],
      ['Bluepipe Plumbing (sample)', 'Plumbing', 'Dallas', 'TX', 4],
      ['Clearflow Mechanical (sample)', 'HVAC', 'Irving', 'TX', 5],
      ['Thermal Shield Insulation (sample)', 'Insulation', 'Dallas', 'TX', 4],
      ['Granite Line Concrete (sample)', 'Concrete', 'Garland', 'TX', 3],
      ['Level Best Drywall (sample)', 'Drywall', 'Arlington', 'TX', 4],
    ];
    for (const [company, trade, city, state, rating] of subs) {
      run('INSERT INTO subs (company, trade, city, state, rating, email) VALUES (?, ?, ?, ?, ?, ?)',
        company, trade, city, state, rating, `bids@${company.split(' ')[0].toLowerCase()}.example.com`);
    }
  }

  if ((get<{ n: number }>('SELECT COUNT(*) AS n FROM projects')?.n ?? 0) === 0) {
    const due = new Date(Date.now() + 9 * 86400000).toISOString().slice(0, 10);
    const pid = Number(run("INSERT INTO projects (name, client, location, bid_due, notes) VALUES ('Sample — Riverside Office TI', 'Sample Owner LLC', 'Dallas, TX', ?, 'Demo project created on first run. Delete it any time.')", due).lastInsertRowid);
    const elec = get<{ id: number }>("SELECT id FROM subs WHERE trade = 'Electrical' ORDER BY id LIMIT 1")!.id;
    for (const s of [elec, elec + 1, elec + 2]) run("INSERT INTO invitations (project_id, sub_id, trade, status) VALUES (?, ?, 'Electrical', 'sent')", pid, s);
    const bid = (sub: number, items: [string, number | null][], excl: string) =>
      run("INSERT INTO bids (project_id, sub_id, trade, items, exclusions) VALUES (?, ?, 'Electrical', ?, ?)", pid, sub,
        JSON.stringify(items.map(([scope, amount]) => ({ scope, amount }))), excl);
    bid(elec, [['Service & Main Panel', 42000], ['Branch Wiring', 68000], ['Lighting', 41000], ['Fire Alarm Rough-In', 8900]], 'Permits by GC');
    bid(elec + 1, [['Service & Main Panel', 38500], ['Branch Wiring', 71200], ['Lighting', 44500], ['Fire Alarm Rough-In', null]], 'Fire alarm excluded');
    bid(elec + 2, [['Service & Main Panel', 44200], ['Branch Wiring', 65400], ['Lighting', 43200], ['Fire Alarm Rough-In', 9400]], '');
    run("UPDATE invitations SET status = 'responded' WHERE project_id = ?", pid);
    run(`INSERT INTO estimate_lines (project_id, division, description, qty, unit, material_rate, labor_rate, price_source)
         VALUES (?, '09', 'Drywall 5/8" Type X', 6480, 'SF', 1.35, 2.4, 'history'), (?, '09', 'Acoustic Ceiling Tile', 4100, 'SF', 3.1, 3.1, 'history')`, pid, pid);
  }
}
