export interface LhmNode {
  id?: number;
  Text: string;
  Min?: string;
  Value?: string;
  Max?: string;
  SensorId?: string;
  Type?: string;
  Children?: LhmNode[];
}

export interface FlatSensor {
  hardware: string;
  category: string;
  name: string;
  value: number;
  rawValue: string;
  sensorId: string;
}

export function parseNumericValue(raw?: string): number | null {
  if (!raw) return null;
  const match = raw.replace(',', '.').match(/-?\d+(\.\d+)?/);
  return match ? Number.parseFloat(match[0]) : null;
}

export function collectSensors(
  node: LhmNode,
  hardware = '',
  category = '',
  out: FlatSensor[] = []
): FlatSensor[] {
  const isSensor = Boolean(node.SensorId);
  const nextHardware = isSensor ? hardware : hardware || (node.Children?.length ? node.Text : '');
  const nextCategory = !isSensor && node.Children?.length ? node.Text : category;

  if (node.SensorId && node.Value !== undefined) {
    const numeric = parseNumericValue(node.Value);
    if (numeric !== null) {
      out.push({
        hardware: hardware || node.Text,
        category,
        name: node.Text,
        value: numeric,
        rawValue: node.Value,
        sensorId: node.SensorId,
      });
    }
  }

  for (const child of node.Children ?? []) {
    collectSensors(child, node.id === 0 ? '' : nextHardware, nextCategory, out);
  }
  return out;
}

export function pickDefaultSensorId(
  sensors: FlatSensor[],
  idPattern: RegExp,
  namePatterns: RegExp[]
): string | null {
  const candidates = sensors.filter((s) => idPattern.test(s.sensorId));
  for (const pattern of namePatterns) {
    const hit = candidates.find((s) => pattern.test(s.name));
    if (hit) return hit.sensorId;
  }
  return candidates[0]?.sensorId ?? null;
}

export async function fetchLhmData(url: string): Promise<LhmNode> {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText}`);
  }
  return (await res.json()) as LhmNode;
}
