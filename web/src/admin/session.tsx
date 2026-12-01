import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

export type Role = 'owner' | 'manager' | 'reception' | 'instructor';
export interface Me {
  staff: { id: string; name: string; role: Role };
  tenant: { id: string; name: string; slug: string; plan_tier: string; grace_days: number };
  units: { id: string; name: string; capacity: number | null }[];
}

interface Ctx extends Me {
  unitId: string | null; // null = todas (só dona/gerente)
  setUnitId: (id: string | null) => void;
  can: (...roles: Role[]) => boolean;
}

const SessionCtx = createContext<Ctx | null>(null);

export function SessionProvider({ me, children }: { me: Me; children: ReactNode }) {
  const allAllowed = me.staff.role === 'owner' || me.staff.role === 'manager';
  const key = `unit:${me.staff.id}`;
  const [unitId, setUnit] = useState<string | null>(() => {
    const saved = localStorage.getItem(key);
    if (saved && me.units.some((u) => u.id === saved)) return saved;
    return allAllowed ? null : me.units[0]?.id ?? null;
  });
  useEffect(() => {
    if (unitId) localStorage.setItem(key, unitId); else localStorage.removeItem(key);
  }, [unitId, key]);
  const setUnitId = (id: string | null) => setUnit(id === null && !allAllowed ? me.units[0]?.id ?? null : id);
  const can = (...roles: Role[]) => roles.includes(me.staff.role);
  return <SessionCtx.Provider value={{ ...me, unitId, setUnitId, can }}>{children}</SessionCtx.Provider>;
}

export function useSession() {
  const c = useContext(SessionCtx);
  if (!c) throw new Error('useSession fora do provider');
  return c;
}

/** Unidade para telas que exigem uma unidade específica (recepção, lotação). */
export function useRequiredUnit() {
  const s = useSession();
  return s.unitId ?? s.units[0]?.id;
}

/** Seletor de unidade dentro da página (telas que só fazem sentido para uma unidade). */
export function UnitPicker() {
  const s = useSession();
  const current = useRequiredUnit();
  if (s.units.length < 2) return null;
  return (
    <div className="segmented" role="group" aria-label="Unidade">
      {s.units.map((u) => <button key={u.id} aria-pressed={u.id === current} onClick={() => s.setUnitId(u.id)}>{u.name}</button>)}
    </div>
  );
}
