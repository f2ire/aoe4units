import React from 'react';
import { AoE4Unit, getPrimaryWeapon, getArmorValue, getResistanceValue, getTotalCost } from '@/data/unified-units';
import type { UnifiedVariation } from '@/data/unified-units';
import { Card, CardHeader, CardContent, CardFooter } from '@/components/ui/card';
import { cn, formatClassNames } from '@/lib/utils';
import { useState } from 'react';
import { Flag } from 'lucide-react';
import { ReportDialog } from '@/components/report/ReportDialog';
import type { ReportContext } from '@/lib/report/types';

interface VersusMetricsProps {
  dps: number | null;
  dpsPerCost: number | null;
  hitsToKill: number | null;
  secondaryHitsToKill?: number;
  killByWeapon?: { name: string; count: number; cycle: number };
  secondaryDamage?: number;
  approachDamage?: number;
  killTimeline?: { t: number; weapon: string; dmg: number; cum: number }[];
  approachTimeline?: { t: number; weapon: string; dmg: number }[];
  approachShots?: number;
  timeToKill: number | null;
  effectiveDamagePerHit: number | null;
  bugAttackSpeed: boolean;
  formula: string;
  opponentFormula?: string;
  isWinner?: boolean;
  isLoser?: boolean;
  isDraw?: boolean;
  opponentClasses?: string[];
  opponentDps?: number | null;
  opponentDpsPerCost?: number | null;
  opponentHitsToKill?: number | null;
  opponentTimeToKill?: number | null;
  // At Equal Cost mode
  multiplier?: number;
  totalCost?: number;
  opponentMultiplier?: number;
  opponentTotalCost?: number;
  opponentHp?: number;
  winnerHpRemaining?: number;
  winnerHpStd?: number;
  winnerUnitsRemaining?: number;
  winnerUnitsStd?: number;
  resourceDifference?: number;
  resourceStd?: number;
  winRate?: number;
  loserUnitsToWin?: number;
  loserUnitsToWinExceeded?: boolean;
  loserUnitsToWinApprox?: boolean;
  unitsToOS?: number;
  opponentName?: string;
}

interface UnitCardProps {
  unit?: AoE4Unit;
  variation?: UnifiedVariation;
  side?: "left" | "right";
  onClick?: () => void;
  className?: string;
  isSelected?: boolean;
  mode?: "comparative" | "versus";
  versusMetrics?: VersusMetricsProps;
  // Comparison stats (opponent unit)
  compareHp?: number;
  compareAttack?: number;
  compareMeleeArmor?: number;
  compareRangedArmor?: number;
  compareSpeed?: number;
  compareAttackSpeed?: number;
  compareMaxRange?: number;
  dps?: number; // comparative mode: DPS against the opposing unit (its armor/resistances applied)
  compareDps?: number;
  bonusDamage?: any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
  compareBonusDamage?: any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
  maxBonusDamageLines?: number; // Maximum number of bonus lines for alignment
  chargeBonus?: number;
  compareChargeBonus?: number;
  compareCost?: number;
  comparePopulation?: number;
  compareProductionTime?: number;
  secondaryWeapons?: any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
  showSecondaryWeaponRow?: boolean; // true if at least one side has secondary weapons (for alignment)
  maxHpBonusFraction?: number; // attacker's bonus damage per hit = fraction × enemy max HP (e.g. Kanabo Samurai)
  opponentArmorPenetration?: number; // opponent's armorPenetration — reduces this unit's effective armor
  opponentAttackSpeedDebuff?: number; // opponent's AS debuff — multiplies this unit's attack interval by (1 + value)
  opponentVersusDebuff?: number; // opponent's versusOpponentDamageDebuff — multiplies this unit's damage output
  opponentBonusDamageReduction?: number; // opponent's bonusDamageReduction — reduces this unit's effective bonus damage
  opponentClasses?: string[]; // defender's classes — filters which bonus damage entries show the reduction
  reportContext?: ReportContext; // enables the community "Report" button (hidden in the share image)
}

// Returns true if the modifier's target classes match any of the opponent's classes
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function bonusAppliesTo(modTarget: any, opponentClasses: string[]): boolean {
  const spec = modTarget?.class;
  if (!spec || !Array.isArray(spec) || spec.length === 0) return true;
  const tokens = new Set<string>();
  opponentClasses.forEach(c => {
    const lower = c.toLowerCase();
    lower.split(/\s+/).forEach(t => tokens.add(t));
    tokens.add(lower);
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const groups: string[][] = spec.some((v: any) => Array.isArray(v)) ? spec : [spec];
  return groups.some((group: string[]) => Array.isArray(group) && group.every(req => tokens.has(req.toLowerCase())));
}

// ── Formula parser ────────────────────────────────────────────────────────────
// Extracts structured data from the formula string produced by combat.ts
interface ParsedFormula {
  base: number | null;
  bonus: number | null;
  healthBonus: number;
  armor: number | null;
  effective: number | null;
  resistancePct: number | null;
  chargeWeapon: { name: string; damage: number; speed: number } | null;
  kiting: {
    type: 'never-catches';
    meleeSpeed: number | null;
    rangedSpeed: number | null;
  } | {
    type: 'kiting';
    approachTime: number;
    freeHits: number;
    chargeSpeedBoost: number | null;
    kitingTime: number;
    kitingHits: number;
    contactTime: number;
  } | null;
  movement: { approachTime: number } | null;
  dieBeforeContact: boolean;
  meleeContactTime: number | null;
}

function extractBracketSection(formula: string, marker: string): string | null {
  const idx = formula.indexOf(marker);
  if (idx === -1) return null;
  let depth = 0;
  for (let i = idx; i < formula.length; i++) {
    if (formula[i] === '[') depth++;
    else if (formula[i] === ']') { depth--; if (depth === 0) return formula.slice(idx + 1, i); }
  }
  return null;
}

function parseFormula(formula: string): ParsedFormula {
  const result: ParsedFormula = {
    base: null, bonus: null, healthBonus: Number(formula.match(/Low HP\(([\d.]+)\)/)?.[1] ?? 0),
    armor: null, effective: null, resistancePct: null,
    chargeWeapon: null, kiting: null, movement: null,
    dieBeforeContact: false, meleeContactTime: null,
  };

  // Charge weapon section: [1st hit: Name (X dmg, t=Ys)]
  const chargeSection = extractBracketSection(formula, '[1st hit:');
  if (chargeSection) {
    const m = chargeSection.match(/1st hit: (.+?) \((\d+(?:\.\d+)?) dmg, t=([\d.]+)s\)/);
    if (m) result.chargeWeapon = { name: m[1], damage: parseFloat(m[2]), speed: parseFloat(m[3]) };
  }

  // Kiting section: [Kiting: ...] — may contain nested [...]
  const kitingSection = extractBracketSection(formula, '[Kiting:');
  if (kitingSection) {
    if (kitingSection.includes('cannot catch') || kitingSection.includes('permanently out of reach')) {
      const sm = kitingSection.match(/melee \(([\d.]+) t\/s\) cannot catch ranged kiting at ([\d.]+) t\/s/);
      result.kiting = {
        type: 'never-catches',
        meleeSpeed: sm ? parseFloat(sm[1]) : null,
        rangedSpeed: sm ? parseFloat(sm[2]) : null,
      };
    } else {
      const am = kitingSection.match(/approach ([\d.]+)s \(\+([\d]+) free hits\)/);
      const csm = kitingSection.match(/charge ×([\d.]+) speed/);
      const km = kitingSection.match(/kiting ([\d.]+)s \(\+([\d]+) hits\)/);
      const cm = kitingSection.match(/contact t=([\d.]+)s/);
      result.kiting = {
        type: 'kiting',
        approachTime: am ? parseFloat(am[1]) : 0,
        freeHits: am ? parseInt(am[2]) : 0,
        chargeSpeedBoost: csm ? parseFloat(csm[1]) : null,
        kitingTime: km ? parseFloat(km[1]) : 0,
        kitingHits: km ? parseInt(km[2]) : 0,
        contactTime: cm ? parseFloat(cm[1]) : 0,
      };
    }
  }

  // Movement section: [Movement: +Xs approach] (ranged vs ranged)
  const movSection = extractBracketSection(formula, '[Movement:');
  if (movSection) {
    const m = movSection.match(/\+([\d.]+)s approach/);
    result.movement = { approachTime: m ? parseFloat(m[1]) : 0 };
  }

  // Melee outcome sections
  result.dieBeforeContact = formula.includes('[Dies before contact]');
  const contactSection = extractBracketSection(formula, '[contact at t=');
  if (contactSection) {
    const m = contactSection.match(/t=([\d.]+)s/);
    result.meleeContactTime = m ? parseFloat(m[1]) : null;
  }

  // Main damage params
  result.base = (formula.match(/Base\(([\d.]+)\)/) ?? [])[1] !== undefined ? parseFloat((formula.match(/Base\(([\d.]+)\)/) ?? [])[1]) : null;
  result.bonus = (formula.match(/Bonus\(([\d.]+)\)/) ?? [])[1] !== undefined ? parseFloat((formula.match(/Bonus\(([\d.]+)\)/) ?? [])[1]) : null;
  result.armor = (formula.match(/Armor\(([\d.]+)\)/) ?? [])[1] !== undefined ? parseFloat((formula.match(/Armor\(([\d.]+)\)/) ?? [])[1]) : null;
  result.resistancePct = (formula.match(/1 - ([\d.]+)% resistance/) ?? [])[1] !== undefined ? parseFloat((formula.match(/1 - ([\d.]+)% resistance/) ?? [])[1]) : null;
  // Effective damage: the value after the last ") = " before ";"
  const effM = formula.match(/\) = ([\d.]+)(?:;|\s|$)/);
  result.effective = effM ? parseFloat(effM[1]) : null;

  return result;
}

// Format a number with up to 3 decimals, trailing zeros trimmed (e.g. 1.5 → "1.5", 1.2345 → "1.235", 12 → "12")
const round3 = (n: number | null | undefined): string =>
  n == null ? '—' : (Math.round(n * 1000) / 1000).toString();

export const UnitCard = ({
  unit,
  variation,
  mode = 'comparative',
  versusMetrics,
  compareHp,
  compareAttack,
  compareMeleeArmor,
  compareRangedArmor,
  compareSpeed,
  compareAttackSpeed,
  compareMaxRange,
  dps,
  compareDps,
  bonusDamage,
  compareBonusDamage,
  maxBonusDamageLines,
  chargeBonus,
  compareChargeBonus,
  compareCost,
  comparePopulation,
  compareProductionTime,
  secondaryWeapons,
  showSecondaryWeaponRow,
  maxHpBonusFraction,
  opponentArmorPenetration,
  opponentAttackSpeedDebuff,
  opponentVersusDebuff,
  opponentBonusDamageReduction,
  opponentClasses,
  reportContext,
  side,
  className
}: UnitCardProps) => {
  const [showFormula, setShowFormula] = useState(false);
  const displayData = variation || unit;
  if (!displayData) return null;

  const primaryWeapon = getPrimaryWeapon(displayData);
  const meleeArmor = getArmorValue(displayData, 'melee');
  const rangedArmor = getArmorValue(displayData, 'ranged');
  const armorPen = opponentArmorPenetration ?? 0;
  const effectiveMeleeArmor = armorPen > 0 ? Math.max(0, meleeArmor - armorPen) : null;
  const effectiveRangedArmor = armorPen > 0 ? Math.max(0, rangedArmor - armorPen) : null;
  const bonusDmgReduction = opponentBonusDamageReduction ?? 0;
  const asDebuff = opponentAttackSpeedDebuff ?? 0;
  const effectiveAttackSpeed = (asDebuff > 0 && primaryWeapon?.speed) ? primaryWeapon.speed * (1 + asDebuff) : null;
  const versusDebuff = opponentVersusDebuff ?? 1;
  const effectiveAttackDmg = (versusDebuff < 1 && primaryWeapon) ? Math.round((primaryWeapon.damage || 0) * versusDebuff) : null;
  const rangedResistance = getResistanceValue(displayData, 'ranged');
  const gunpowderResistance = getResistanceValue(displayData, 'gunpowder');
  const meleeResistanceRaw = getResistanceValue(displayData, 'melee');
  const meleeVulnerability = meleeResistanceRaw < 0 ? -meleeResistanceRaw : 0;
  const totalCost = variation ? getTotalCost(variation) : (unit ? getTotalCost(unit) : 0);
  const effectiveHp = Math.round(displayData.hitpoints * ((displayData as any).hpStartFraction ?? 1)); // eslint-disable-line @typescript-eslint/no-explicit-any
  const costs = variation ? variation.costs : unit!.costs;
  const productionTime = (costs as unknown as { time?: number })?.time;
  const movement = 'movement' in displayData ? displayData.movement : undefined;
  const civs = displayData.civs;
  const population = 'costs' in displayData && (displayData as unknown as { costs?: { popcap?: number } }).costs?.popcap;


  const getComparisonColor = (myValue: number, compareValue?: number, higherIsBetter: boolean = true, minDiff: number = 0.05, isAbsoluteThreshold: boolean = false) => {
    if (compareValue === undefined) return { color: '', symbol: '' };
    const diff = myValue - compareValue;
    const threshold = isAbsoluteThreshold ? minDiff : compareValue * minDiff;
    if (Math.abs(diff) <= threshold) return { color: '', symbol: '' };
    const isBetter = higherIsBetter ? diff > 0 : diff < 0;
    return { color: isBetter ? 'text-green-500' : 'text-orange-400', symbol: isBetter ? '△' : '▽' };
  };

  const crown = versusMetrics?.isWinner ? (
    <span className="ml-2 inline-flex items-center text-xs font-semibold text-yellow-500" title="Winner" aria-label="Winner">👑</span>
  ) : null;

  // Build opponent class set for versus mode bonus matching
  // "building" must only match when the class IS exactly "building" — not extracted from compound names
  // like "golden_age_tier_3_building_abb" (Abbasid villager), which would falsely trigger building bonuses.
  const EXACT_ONLY_OPP_TOKENS = new Set(['building']);
  const expandedOpp = new Set<string>();
  if (mode === 'versus' && versusMetrics?.opponentClasses) {
    const opp = versusMetrics.opponentClasses.map(c => c.toLowerCase());
    for (const cls of opp) {
      expandedOpp.add(cls);
      if (cls.includes('_')) {
        const parts = cls.split('_');
        const negatedTokens = new Set<string>();
        for (let i = 0; i < parts.length - 1; i++) {
          if (parts[i] === 'non') negatedTokens.add(parts[i + 1]);
        }
        for (const part of parts) {
          if (part && part !== 'non' && !negatedTokens.has(part) && !EXACT_ONLY_OPP_TOKENS.has(part)) {
            expandedOpp.add(part);
          }
        }
      }
    }
  }

  // Compute the applicable bonus from a modifier list against expandedOpp
  const computeApplicableBonus = (modifiers: any[]): number => { // eslint-disable-line @typescript-eslint/no-explicit-any
    if (expandedOpp.size === 0) return 0;
    let bonus = 0;
    for (const mod of modifiers) {
      const spec = mod.target?.class;
      if (!spec) continue;
      const groups: string[][] = Array.isArray(spec) && spec.some(v => Array.isArray(v)) ? (spec as unknown as string[][]) : [spec as unknown as string[]];
      if (groups.some(group => Array.isArray(group) && group.every(req => expandedOpp.has(req.toLowerCase())))) {
        bonus += (mod.value ?? mod.amount ?? 0) as number;
      }
    }
    return bonus;
  };

  // Calculate applicable bonus against the opponent for the primary weapon
  const applicableBonus = primaryWeapon?.modifiers?.length ? computeApplicableBonus(primaryWeapon.modifiers as any[]) : 0; // eslint-disable-line @typescript-eslint/no-explicit-any

  return (
    <Card
      className={cn(
        'relative flex flex-col p-2 sm:p-4 border-2 bg-card cursor-pointer transition-all duration-300 overflow-hidden',
        versusMetrics?.isWinner ? 'border-yellow-400' : 'border-border',
        className
      )}
    >
      {mode === 'versus' && versusMetrics && (
        <>
          <div
            className={cn(
              'pointer-events-none absolute inset-0 z-10 rounded-lg',
              versusMetrics.isWinner && 'ring-2 ring-yellow-400 bg-gradient-to-b from-yellow-500/25 to-transparent shadow-[0_0_15px_rgba(255,215,0,0.5)]',
              versusMetrics.isLoser && 'ring-2 ring-zinc-700 bg-gradient-to-b from-zinc-800/40 to-transparent',
              versusMetrics.isDraw && 'ring-2 ring-blue-400 bg-gradient-to-b from-blue-500/20 to-transparent'
            )}
          />
          <div className="absolute top-2 right-2 z-20">
            {versusMetrics.isWinner && <span className="rounded bg-yellow-400 px-2 py-1 text-xs font-semibold text-black shadow">Winner</span>}
            {versusMetrics.isLoser && <span className="rounded bg-zinc-700 px-2 py-1 text-xs font-semibold text-white shadow">Loser</span>}
            {versusMetrics.isDraw && <span className="rounded bg-blue-500 px-2 py-1 text-xs font-semibold text-white shadow">Draw</span>}
          </div>
        </>
      )}
      {reportContext && (
        <div className="absolute top-2 left-2 z-30" data-hide-in-share>
          <ReportDialog
            context={reportContext}
            trigger={
              <button
                type="button"
                onClick={(e) => e.stopPropagation()}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:text-xs"
                title="Report wrong data for this unit"
              >
                <Flag className="h-3 w-3" /> Report
              </button>
            }
          />
        </div>
      )}
      <div className="relative z-20 flex flex-col gap-2.5 sm:gap-4">
        {/* Header */}
        <div className="flex items-center gap-2 sm:gap-3 pt-5">
          <img
            src={displayData.icon}
            alt={displayData.name}
            className="w-11 h-11 sm:w-16 sm:h-16 object-contain"
            onError={(e) => {
              e.currentTarget.src = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="%23333"/><text x="50%" y="50%" fill="%23fff" text-anchor="middle" dy=".3em" font-size="24">?</text></svg>';
            }}
          />
          <div className="flex-1">
            <h3
              className="text-sm sm:text-lg font-serif font-semibold break-words"
              title={displayData.name}
              aria-label={displayData.name}
            >
              {displayData.name.length > 20
                ? `${displayData.name.substring(0, 20)}...`
                : displayData.name}
            </h3>
            {mode === 'versus' && versusMetrics?.multiplier && versusMetrics.multiplier > 1 && (
              <p className="text-xs text-muted-foreground mt-0.5">
                {versusMetrics.multiplier} × {displayData.name} = {versusMetrics.totalCost} cost
              </p>
            )}
          </div>
        </div>

        {/* Comparative Mode */}
        {mode === 'comparative' && (
          <div className="space-y-1.5 text-xs sm:space-y-2 sm:text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">HP</span>
              <span className={cn('flex items-center gap-1', getComparisonColor(effectiveHp, compareHp).color)}>
                {getComparisonColor(effectiveHp, compareHp).symbol && <span className="text-xs">{getComparisonColor(effectiveHp, compareHp).symbol}</span>}
                {effectiveHp}
              </span>
            </div>
            {primaryWeapon && (
              <div className="flex flex-col">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Attack</span>
                  <span className={cn('flex items-center gap-1', getComparisonColor((primaryWeapon.damage || 0) * (primaryWeapon.burst?.count || 1), compareAttack).color)}>
                    {getComparisonColor((primaryWeapon.damage || 0) * (primaryWeapon.burst?.count || 1), compareAttack).symbol && <span className="text-xs">{getComparisonColor((primaryWeapon.damage || 0) * (primaryWeapon.burst?.count || 1), compareAttack).symbol}</span>}
                    {Math.round(primaryWeapon.damage || 0)}{primaryWeapon.burst?.count && primaryWeapon.burst.count > 1 && primaryWeapon.burst.decay === undefined ? ` × ${primaryWeapon.burst.count}` : ''} ({primaryWeapon.type})
                    {effectiveAttackDmg !== null && (
                      <span className="text-orange-400">
                        (→{effectiveAttackDmg})
                      </span>
                    )}
                  </span>
                </div>
                {primaryWeapon.burst?.count && primaryWeapon.burst.count > 1 && primaryWeapon.burst.decay !== undefined && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground text-xs italic pl-2">+ 2nd bolt</span>
                    <span className="text-xs text-muted-foreground">
                      {Math.round((primaryWeapon.damage || 0) * primaryWeapon.burst.decay)} ({primaryWeapon.type})
                    </span>
                  </div>
                )}
                {showSecondaryWeaponRow && (
                  secondaryWeapons && secondaryWeapons.length > 0 ? (
                    secondaryWeapons.map((w: any, i: number) => ( // eslint-disable-line @typescript-eslint/no-explicit-any
                      <div key={i}>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground text-xs italic pl-2">+ {w.name || 'weapon'}</span>
                          <span className="text-xs text-muted-foreground">
                            {(() => {
                              const mods = w.modifiers || [];
                              const hasBurst = w.burst?.count && w.burst.count > 1;
                              const base = Math.round(w.damage || 0);
                              if (hasBurst) return `${base} × ${w.burst.count}`;
                              return `${base}`;
                            })()} ({w.type})
                          </span>
                        </div>
                        {(w.modifiers || []).length > 0 && (w.modifiers || []).map((mod: any, mi: number) => { // eslint-disable-line @typescript-eslint/no-explicit-any
                          const targetClasses = mod.target?.class?.flat() || [];
                          const targetName = formatClassNames(targetClasses);
                          const rawBonus = Math.round(mod.value || 0);
                          const applies = !opponentClasses || opponentClasses.length === 0 || bonusAppliesTo(mod.target, opponentClasses);
                          const effectiveBonus = bonusDmgReduction > 0 && applies ? Math.round(rawBonus * (1 - bonusDmgReduction)) : null;
                          return (
                            <div key={mi} className="flex justify-between text-xs pl-4">
                              <span className="text-muted-foreground">+{rawBonus} vs</span>
                              <span className="text-muted-foreground capitalize flex items-center gap-1">
                                {targetName}
                                {effectiveBonus !== null && (
                                  <span
                                    className="text-orange-400 underline decoration-dotted cursor-help"
                                    title={`Effective bonus vs opponent: ${rawBonus} × (1 − ${Math.round(bonusDmgReduction * 100)}%) = ${effectiveBonus} (opponent's bonus damage reduction)`}>
                                    {' '}(→{effectiveBonus})
                                  </span>
                                )}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    ))
                  ) : (maxHpBonusFraction ?? 0) > 0 ? (
                    <div className="flex justify-between">
                      <span className="text-muted-foreground text-xs italic pl-2">+ Atk bonus</span>
                      <span className="text-xs text-muted-foreground">+{Math.round((maxHpBonusFraction ?? 0) * 100)}% enemy max HP</span>
                    </div>
                  ) : (
                    <div className="h-5" />
                  )
                )}
                {(bonusDamage && bonusDamage.length > 0) || maxBonusDamageLines ? (
                  <div className="pl-2 space-y-1">
                    {bonusDamage?.map((modifier: any, idx: number) => { // eslint-disable-line @typescript-eslint/no-explicit-any
                      if (modifier.hidden) return <div key={idx} className="h-4" />;

                      // Special display for charge bonus
                      if (modifier.isChargeBonus) {
                        const compareModifier = compareBonusDamage?.[idx];
                        const comparison = compareModifier && !compareModifier.hidden && compareModifier.isChargeBonus
                          ? getComparisonColor(modifier.value, compareModifier.value)
                          : { color: '', symbol: '' };
                        return (
                          <div key={idx} className="flex justify-between text-xs">
                            <span className={cn('flex items-center gap-1', comparison.color)}>
                              {comparison.symbol && <span className="text-[10px]">{comparison.symbol}</span>}
                              +{modifier.chargeBonusBurst > 1
                                ? `${Math.round(modifier.value / modifier.chargeBonusBurst)}×${modifier.chargeBonusBurst}`
                                : Math.round(modifier.value)} {modifier.chargeBonusLabel ?? 'Charge'}
                            </span>
                          </div>
                        );
                      }

                      const targetClasses = modifier.target?.class?.flat() || [];
                      const targetName = formatClassNames(targetClasses);
                      const compareModifier = compareBonusDamage?.[idx];
                      let comparison = { color: '', symbol: '' };
                      if (compareModifier && !compareModifier.hidden) {
                        const compareClasses = compareModifier.target?.class?.flat() || [];
                        if (compareClasses.join(' ') === targetClasses.join(' ')) {
                          comparison = getComparisonColor(modifier.value, compareModifier.value);
                        }
                      }
                      const modApplies = !opponentClasses || opponentClasses.length === 0 || bonusAppliesTo(modifier.target, opponentClasses);
                      const effectiveReduction = bonusDmgReduction > 0 && modApplies ? bonusDmgReduction : 0;
                      return (
                        <div key={idx} className="flex justify-between text-xs">
                          <span className={cn('flex items-center gap-1', comparison.color)}>
                            {comparison.symbol && <span className="text-[10px]">{comparison.symbol}</span>}
                            +{Math.round(modifier.value)}{(versusDebuff < 1 || effectiveReduction > 0) && (
                              <span className="text-orange-400">
                                (→{Math.round(modifier.value * (versusDebuff < 1 ? versusDebuff : 1) * (1 - effectiveReduction))})
                              </span>
                            )} vs
                          </span>
                          <span>{targetName}</span>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            )}
            {primaryWeapon && primaryWeapon.speed && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Attack Speed</span>
                <span className={cn('flex items-center gap-1', getComparisonColor(primaryWeapon.speed, compareAttackSpeed, false).color)}>
                  {getComparisonColor(primaryWeapon.speed, compareAttackSpeed, false).symbol && <span className="text-xs">{getComparisonColor(primaryWeapon.speed, compareAttackSpeed, false).symbol}</span>}
                  {round3(primaryWeapon.speed)}s
                  {effectiveAttackSpeed !== null && (
                    <span
                      className="text-orange-400 underline decoration-dotted cursor-help"
                      title={`Effective attack speed vs opponent: ${round3(primaryWeapon.speed)}s × ${round3(1 + asDebuff)} = ${round3(effectiveAttackSpeed)}s (opponent's Bludgeoning Attacks)`}>
                      {' '}(→{round3(effectiveAttackSpeed)}s)
                    </span>
                  )}
                </span>
              </div>
            )}
            {dps !== undefined && (
              <div className="flex justify-between">
                <span
                  className="text-muted-foreground underline decoration-dotted cursor-help"
                  title="Damage per second against the opposing unit (its armor, resistances and bonus-damage matching applied)">
                  DPS
                </span>
                <span className={cn('flex items-center gap-1', getComparisonColor(dps, compareDps).color)}>
                  {getComparisonColor(dps, compareDps).symbol && <span className="text-xs">{getComparisonColor(dps, compareDps).symbol}</span>}
                  {round3(dps)}
                </span>
              </div>
            )}
            {primaryWeapon && primaryWeapon.range?.max && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Range</span>
                <span className="flex items-center gap-1">
                  {round3(primaryWeapon.range.min)} - <span className={getComparisonColor(primaryWeapon.range.max, compareMaxRange, true, 0.05, true).color}>{round3(primaryWeapon.range.max)}</span>
                </span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-muted-foreground">Melee Armor</span>
              <span className={cn('flex items-center gap-1', getComparisonColor(meleeArmor, compareMeleeArmor).color)}>
                {getComparisonColor(meleeArmor, compareMeleeArmor).symbol && <span className="text-xs">{getComparisonColor(meleeArmor, compareMeleeArmor).symbol}</span>}
                <span
                  title={meleeVulnerability > 0 ? `+${meleeVulnerability}% melee damage taken (applied after armor)` : meleeResistanceRaw > 0 ? `${meleeResistanceRaw}% melee damage resistance (applied after armor)` : undefined}
                  className={meleeVulnerability > 0 ? 'underline decoration-dotted cursor-help text-orange-400' : meleeResistanceRaw > 0 ? 'underline decoration-dotted cursor-help' : undefined}>
                  {Math.round(meleeArmor)}
                </span>
                {effectiveMeleeArmor !== null && (
                  <span
                    className={(() => {
                      const eff = Math.round(effectiveMeleeArmor);
                      const cmp = compareMeleeArmor !== undefined ? Math.round(compareMeleeArmor) : null;
                      const color = cmp === null || eff > cmp ? 'text-green-500' : 'text-orange-400';
                      return `${color} underline decoration-dotted cursor-help`;
                    })()}
                    title={`Effective armor vs opponent: ${Math.round(meleeArmor)} − ${armorPen} = ${Math.round(effectiveMeleeArmor)} (opponent's armor penetration)`}>
                    {' '}(→{Math.round(effectiveMeleeArmor)})
                  </span>
                )}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Ranged Armor</span>
              <span className={cn('flex items-center gap-1', getComparisonColor(rangedArmor, compareRangedArmor).color)}>
                {getComparisonColor(rangedArmor, compareRangedArmor).symbol && <span className="text-xs">{getComparisonColor(rangedArmor, compareRangedArmor).symbol}</span>}
                <span
                  title={[
                    rangedResistance > 0 ? `${rangedResistance}% damage resistance vs ranged attacks (applied after armor)` : null,
                    gunpowderResistance > 0 ? `${gunpowderResistance}% damage resistance vs gunpowder attacks (applied after armor)` : null,
                  ].filter(Boolean).join('\n') || undefined}
                  className={(rangedResistance > 0 || gunpowderResistance > 0) ? 'underline decoration-dotted cursor-help' : undefined}>
                  {Math.round(rangedArmor)}
                </span>
                {effectiveRangedArmor !== null && (
                  <span
                    className={(() => {
                      const eff = Math.round(effectiveRangedArmor);
                      const cmp = compareRangedArmor !== undefined ? Math.round(compareRangedArmor) : null;
                      const color = cmp === null || eff > cmp ? 'text-green-500' : 'text-orange-400';
                      return `${color} underline decoration-dotted cursor-help`;
                    })()}
                    title={`Effective armor vs opponent: ${Math.round(rangedArmor)} − ${armorPen} = ${Math.round(effectiveRangedArmor)} (opponent's armor penetration)`}>
                    {' '}(→{Math.round(effectiveRangedArmor)})
                  </span>
                )}
              </span>
            </div>
            {movement && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Speed</span>
                <span className={cn('flex items-center gap-1', getComparisonColor(movement.speed, compareSpeed).color)}>
                  {getComparisonColor(movement.speed, compareSpeed).symbol && <span className="text-xs">{getComparisonColor(movement.speed, compareSpeed).symbol}</span>}
                  {round3(movement.speed)}
                </span>
              </div>
            )}
            {(!!population || !!productionTime) && <div className="border-t border-border my-2" />}
            {!!population && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Population</span>
                <span className={cn('flex items-center gap-1', getComparisonColor(population, comparePopulation, false, 0.01, true).color)}>
                  {getComparisonColor(population, comparePopulation, false, 0.01, true).symbol && <span className="text-xs">{getComparisonColor(population, comparePopulation, false, 0.01, true).symbol}</span>}
                  {population}
                </span>
              </div>
            )}
            {!!productionTime && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Production Time</span>
                <span className={cn('flex items-center gap-1', getComparisonColor(productionTime, compareProductionTime, false).color)}>
                  {getComparisonColor(productionTime, compareProductionTime, false).symbol && <span className="text-xs">{getComparisonColor(productionTime, compareProductionTime, false).symbol}</span>}
                  {productionTime}s
                </span>
              </div>
            )}
            <div className="border-t border-border my-2" />
            <div className="flex justify-between">
              <span className="text-muted-foreground">Total Cost</span>
              <span className={cn('flex items-center gap-1 font-medium', getComparisonColor(totalCost, compareCost, false).color)}>
                {getComparisonColor(totalCost, compareCost, false).symbol && <span className="text-xs">{getComparisonColor(totalCost, compareCost, false).symbol}</span>}
                {Math.round(totalCost)}
              </span>
            </div>
            <div className="space-y-1 text-xs">
              {costs.food > 0 && <div className="flex justify-between"><span className="text-muted-foreground flex items-center gap-1"><img src="/resources/food.png" alt="Food" className="w-3.5 h-3.5" />Food</span><span>{Math.round(costs.food)}</span></div>}
              {costs.wood > 0 && <div className="flex justify-between"><span className="text-muted-foreground flex items-center gap-1"><img src="/resources/wood.png" alt="Wood" className="w-3.5 h-3.5" />Wood</span><span>{Math.round(costs.wood)}</span></div>}
              {costs.gold > 0 && <div className="flex justify-between"><span className="text-muted-foreground flex items-center gap-1"><img src="/resources/gold.png" alt="Gold" className="w-3.5 h-3.5" />Gold</span><span>{Math.round(costs.gold)}</span></div>}
              {costs.stone > 0 && <div className="flex justify-between"><span className="text-muted-foreground flex items-center gap-1"><img src="/resources/stone.png" alt="Stone" className="w-3.5 h-3.5" />Stone</span><span>{Math.round(costs.stone)}</span></div>}
              {(costs.oliveoil ?? 0) > 0 && (
                <div className="flex justify-between"><span className="text-muted-foreground flex items-center gap-1"><img src={civs.includes('mac') ? '/resources/silver.png' : '/resources/oliveoil.png'} alt={civs.includes('mac') ? 'Silver' : 'Olive Oil'} className="w-3.5 h-3.5" />{civs.includes('mac') ? 'Silver' : 'Olive Oil'}</span><span>{Math.round(costs.oliveoil ?? 0)}</span></div>
              )}
            </div>
          </div>
        )}

        {mode === 'versus' && versusMetrics && (() => {
          const parsed = parseFormula(versusMetrics.formula);
          const parsedOpp = versusMetrics.opponentFormula ? parseFormula(versusMetrics.opponentFormula) : null;
          // Full kiting breakdown is in whichever side has `type: 'kiting'`
          const kitingData = (parsed.kiting?.type === 'kiting' ? parsed.kiting : null)
            ?? (parsedOpp?.kiting?.type === 'kiting' ? parsedOpp.kiting : null);
          // "never-catches" can appear in either side's formula
          const neverCatches = parsed.kiting?.type === 'never-catches' ? parsed.kiting
            : parsedOpp?.kiting?.type === 'never-catches' ? parsedOpp.kiting : null;
          const movementData = parsed.movement ?? parsedOpp?.movement ?? null;
          const hasMovement = !!(kitingData || neverCatches || movementData);
          // Perspective: am I the ranged (kiting) side or the melee side?
          const isRangedSide = parsed.kiting?.type === 'kiting';
          // Melee outcome comes from own formula (contact / dies) OR opponent's opposite
          const dieBeforeContact = parsed.dieBeforeContact || (isRangedSide && (parsedOpp?.dieBeforeContact ?? false));
          const meleeContactTime = parsed.meleeContactTime ?? (isRangedSide ? (parsedOpp?.meleeContactTime ?? null) : null);

          const defenderTotalHp = (versusMetrics.opponentHp ?? effectiveHp) * (versusMetrics.opponentMultiplier || 1);
          const attackerTotalDmg = (versusMetrics.effectiveDamagePerHit || 0) * (versusMetrics.multiplier || 1);
          const cycleStr = primaryWeapon?.speed != null ? round3(primaryWeapon.speed) + 's' : '—';
          const approachShots = versusMetrics.approachShots ?? 0;
          const totalHitsToKill = (versusMetrics.hitsToKill ?? 0) + approachShots || null;
          // Secondary weapon contributed to the kill (event-driven two-timeline TTK in combat.ts)
          const secHitsToKill = versusMetrics.secondaryHitsToKill;
          const killByWeapon = versusMetrics.killByWeapon;
          // Damage breakdown for the Outcome (approach + primary contact + secondary contact)
          const approachDmgTotal = versusMetrics.approachDamage;
          const secondaryDmgTotal = versusMetrics.secondaryDamage;
          const primaryDmgTotal = (versusMetrics.hitsToKill ?? 0) * (versusMetrics.effectiveDamagePerHit ?? 0);
          const totalDmgDealt = primaryDmgTotal + (secondaryDmgTotal ?? 0) + (approachDmgTotal ?? 0);
          // Event chronology (timeline) — contact events + approach pre-damage
          const killTimeline = versusMetrics.killTimeline;
          const approachTimeline = versusMetrics.approachTimeline;
          // HP the defender enters contact with (full HP minus approach pre-damage)
          const contactHp = defenderTotalHp - (approachDmgTotal ?? 0);
          return (
            <div className="space-y-2">

              {/* ── Perspective-based always-visible summary ── */}
              {hasMovement && (
                <div className="text-[10px] leading-snug">
                  {/* Ranged side: show free hits */}
                  {isRangedSide && kitingData && (
                    <span className="text-blue-400">
                      🏃 {kitingData.freeHits + kitingData.kitingHits} free hit{(kitingData.freeHits + kitingData.kitingHits) !== 1 ? 's' : ''} before contact
                    </span>
                  )}
                  {isRangedSide && neverCatches && (
                    <span className="text-green-400">⛔ Melee never catches you</span>
                  )}
                  {/* Melee side: show contact time */}
                  {!isRangedSide && kitingData && (
                    dieBeforeContact
                      ? <span className="text-red-400">⛔ You die before reaching contact</span>
                      : <span className="text-blue-400">⏱ Contact at t={round3(kitingData.contactTime)}s</span>
                  )}
                  {!isRangedSide && neverCatches && (
                    <span className="text-red-400">⛔ You cannot catch the ranged unit</span>
                  )}
                  {/* RvR: approach penalty on both sides */}
                  {movementData && !kitingData && !neverCatches && (
                    <span className="text-blue-400">🏃 +{round3(movementData.approachTime)}s approach penalty</span>
                  )}
                </div>
              )}

              {/* ── Show Calculation button ── */}
              <button
                onClick={() => setShowFormula(!showFormula)}
                data-hide-in-share
                className="w-full text-xs px-2 py-1 rounded bg-primary/10 hover:bg-primary/20 transition-colors text-primary font-medium"
              >
                {showFormula ? '📊 Hide Calculation' : '🔍 Show Calculation'}
              </button>

              {/* ── Detailed calculation panel ── */}
              {showFormula && (
                <div className="text-[10px] leading-relaxed space-y-3 border border-border rounded p-2 bg-muted/30">

                  {/* ── Damage ── */}
                  <div className="space-y-1">
                    <div className="font-semibold text-primary uppercase tracking-wide text-[9px]">
                      ⚔️ Damage{parsed.chargeWeapon ? ' (after 1st hit)' : ''}
                    </div>
                    {parsed.chargeWeapon && (
                      <div className="pl-1 border-l-2 border-amber-400/60 space-y-0.5 mb-1">
                        <div className="font-medium text-amber-400">1st hit — {parsed.chargeWeapon.name}</div>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Damage</span>
                          <span>{round3(parsed.chargeWeapon.damage)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Cycle</span>
                          <span>{round3(parsed.chargeWeapon.speed)}s</span>
                        </div>
                      </div>
                    )}
                    {parsed.base !== null && (
                      <div className="pl-1 border-l-2 border-primary/40 space-y-0.5">
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Base dmg</span>
                          <span>{round3(parsed.base)}</span>
                        </div>
                        {parsed.bonus !== null && parsed.bonus > 0 && (
                          <div className="flex justify-between">
                            <span className="text-muted-foreground">Bonus vs target</span>
                            <span className="text-green-400">+{round3(parsed.bonus)}</span>
                          </div>
                        )}
                        {parsed.armor !== null && parsed.armor > 0 && (
                          <div className="flex justify-between">
                            <span className="text-muted-foreground">Armor</span>
                            <span className="text-red-400">−{round3(parsed.armor)}</span>
                          </div>
                        )}
                        {parsed.resistancePct !== null && (
                          <div className="flex justify-between">
                            <span className="text-muted-foreground">Resistance</span>
                            <span className="text-red-400">×(1−{round3(parsed.resistancePct)}%)</span>
                          </div>
                        )}
                        {parsed.healthBonus > 0 && (
                          <div className="flex justify-between">
                            <span className="text-muted-foreground">Low HP (estimated)</span>
                            <span className="text-green-400">+{round3(parsed.healthBonus)}</span>
                          </div>
                        )}
                        <div className="flex justify-between border-t border-border/50 pt-0.5 font-medium">
                          <span>Effective dmg</span>
                          <span>{parsed.effective !== null ? round3(parsed.effective) : '—'}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Attack cycle</span>
                          <span>{cycleStr}</span>
                        </div>
                        {parsed.effective !== null && primaryWeapon?.speed ? (
                          <div className="flex justify-between font-medium">
                            <span>DPS</span>
                            <span>{round3(parsed.effective / primaryWeapon.speed)}</span>
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>

                  {/* ── Secondary Weapons ── */}
                  {secondaryWeapons && secondaryWeapons.length > 0 && (
                    <div className="space-y-1">
                      <div className="font-semibold text-primary uppercase tracking-wide text-[9px]">
                        ⚔️ Secondary Weapon{secondaryWeapons.length > 1 ? 's' : ''}
                      </div>
                      {secondaryWeapons.map((w: any, i: number) => { // eslint-disable-line @typescript-eslint/no-explicit-any
                        const applicableSecBonus = computeApplicableBonus(w.modifiers || []);
                        const burstCount = w.burst?.count && w.burst.count > 1 ? w.burst.count : 1;
                        const armorVal = w.type === 'melee'
                          ? (compareMeleeArmor || 0)
                          : w.type === 'siege'
                            ? 0
                            : (compareRangedArmor || 0);
                        const effectiveDmg = Math.max(0, (w.damage || 0) * burstCount + applicableSecBonus - armorVal);
                        const cycle = w.speed;
                        const dpsContrib = cycle > 0 ? effectiveDmg / cycle : 0;
                        return (
                          <div key={i} className="pl-1 border-l-2 border-primary/20 space-y-0.5">
                            <div className="font-medium text-primary/80">
                              + {w.name}{burstCount > 1 ? ` ×${burstCount}` : ''} ({w.type})
                            </div>
                            <div className="flex justify-between">
                              <span className="text-muted-foreground">Base dmg</span>
                              <span>{round3(w.damage || 0)}{burstCount > 1 ? ` × ${burstCount}` : ''}</span>
                            </div>
                            {applicableSecBonus > 0 && (
                              <div className="flex justify-between">
                                <span className="text-muted-foreground">Bonus vs target</span>
                                <span className="text-green-400">+{round3(applicableSecBonus)}</span>
                              </div>
                            )}
                            {armorVal > 0 && (
                              <div className="flex justify-between">
                                <span className="text-muted-foreground">Armor</span>
                                <span className="text-red-400">−{round3(armorVal)}</span>
                              </div>
                            )}
                            <div className="flex justify-between border-t border-border/50 pt-0.5">
                              <span className="text-muted-foreground">≈ Effective dmg</span>
                              <span>{round3(effectiveDmg)}</span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-muted-foreground">Attack cycle</span>
                              <span>{round3(cycle)}s</span>
                            </div>
                            <div className="flex justify-between font-medium">
                              <span>≈ DPS</span>
                              <span>{round3(dpsContrib)}</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* ── HP Bonus Damage ── */}
                  {(maxHpBonusFraction ?? 0) > 0 && (
                    <div className="space-y-1">
                      <div className="font-semibold text-primary uppercase tracking-wide text-[9px]">
                        ⚔️ HP Bonus Damage
                      </div>
                      <div className="pl-1 border-l-2 border-primary/20 space-y-0.5">
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Per hit</span>
                          <span>+{Math.round((maxHpBonusFraction ?? 0) * 100)}% of enemy max HP</span>
                        </div>
                        <div className="flex justify-between text-xs text-muted-foreground">
                          <span>Bypasses armor & resistance</span>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* ── Burst Decay Bolt ── */}
                  {primaryWeapon?.burst?.count && primaryWeapon.burst.count > 1 && primaryWeapon.burst.decay !== undefined && (() => {
                    const decayDmg = (primaryWeapon.damage || 0) * primaryWeapon.burst.decay;
                    const decayArmorVal = primaryWeapon.type === 'melee'
                      ? (compareMeleeArmor || 0)
                      : primaryWeapon.type === 'siege'
                        ? 0
                        : (compareRangedArmor || 0);
                    const decayEffectiveDmg = Math.max(0, decayDmg - decayArmorVal);
                    const decayDps = (primaryWeapon.speed || 0) > 0 ? decayEffectiveDmg / primaryWeapon.speed : 0;
                    return (
                      <div className="space-y-1">
                        <div className="font-semibold text-primary uppercase tracking-wide text-[9px]">
                          ⚔️ 2nd Bolt
                        </div>
                        <div className="pl-1 border-l-2 border-primary/20 space-y-0.5">
                          <div className="font-medium text-primary/80">
                            + 2nd bolt ({primaryWeapon.type})
                          </div>
                          <div className="flex justify-between">
                            <span className="text-muted-foreground">Base dmg</span>
                            <span>{round3(decayDmg)}</span>
                          </div>
                          {decayArmorVal > 0 && (
                            <div className="flex justify-between">
                              <span className="text-muted-foreground">Armor</span>
                              <span className="text-red-400">−{round3(decayArmorVal)}</span>
                            </div>
                          )}
                          <div className="flex justify-between border-t border-border/50 pt-0.5">
                            <span className="text-muted-foreground">≈ Effective dmg</span>
                            <span>{round3(decayEffectiveDmg)}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-muted-foreground">Attack cycle</span>
                            <span>{cycleStr}</span>
                          </div>
                          <div className="flex justify-between font-medium">
                            <span>≈ DPS</span>
                            <span>{round3(decayDps)}</span>
                          </div>
                        </div>
                      </div>
                    );
                  })()}

                  {/* ── Movement ── */}
                  {hasMovement && (
                    <div className="space-y-1">
                      <div className="font-semibold text-blue-400 uppercase tracking-wide text-[9px]">🏃 Movement</div>

                      {movementData && !kitingData && !neverCatches && (
                        <div className="pl-1 border-l-2 border-blue-400/60 space-y-0.5">
                          <div className="flex justify-between">
                            <span className="text-muted-foreground">Approach penalty</span>
                            <span>+{round3(movementData.approachTime)}s</span>
                          </div>
                        </div>
                      )}

                      {neverCatches && (
                        <div className="pl-1 border-l-2 border-red-400/60 space-y-0.5">
                          {neverCatches.meleeSpeed !== null && (
                            <>
                              <div className="flex justify-between">
                                <span className="text-muted-foreground">Melee speed</span>
                                <span>{round3(neverCatches.meleeSpeed)} t/s</span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-muted-foreground">Ranged kite speed</span>
                                <span>{round3(neverCatches.rangedSpeed)} t/s</span>
                              </div>
                            </>
                          )}
                          <div className={isRangedSide ? 'text-green-400' : 'text-red-400'}>
                            {isRangedSide ? '→ You permanently out-range melee' : '→ You never reach ranged unit'}
                          </div>
                        </div>
                      )}

                      {kitingData && (
                        <div className="pl-1 border-l-2 border-blue-400/60 space-y-0.5">
                          {kitingData.approachTime > 0 && (
                            <div className="flex justify-between">
                              <span className="text-muted-foreground">Approach phase</span>
                              <span>{round3(kitingData.approachTime)}s (+{kitingData.freeHits} hits)</span>
                            </div>
                          )}
                          {kitingData.chargeSpeedBoost !== null && (
                            <div className="flex justify-between text-amber-400">
                              <span>Melee charge boost</span>
                              <span>×{round3(kitingData.chargeSpeedBoost)}</span>
                            </div>
                          )}
                          {kitingData.kitingTime > 0 && (
                            <div className="flex justify-between">
                              <span className="text-muted-foreground">Kiting phase</span>
                              <span>{round3(kitingData.kitingTime)}s (+{kitingData.kitingHits} hits)</span>
                            </div>
                          )}
                          <div className="flex justify-between border-t border-border/50 pt-0.5">
                            <span className="text-muted-foreground">Pre-contact hits</span>
                            <span>{kitingData.freeHits + kitingData.kitingHits}</span>
                          </div>
                          <div className="flex justify-between font-medium">
                            <span>Contact at</span>
                            <span>t={round3(kitingData.contactTime)}s</span>
                          </div>
                          {isRangedSide ? (
                            dieBeforeContact
                              ? <div className="text-green-400">→ Melee dies before reaching you</div>
                              : meleeContactTime !== null
                                ? <div className="flex justify-between"><span className="text-muted-foreground">Melee hits you at</span><span>t={round3(meleeContactTime)}s</span></div>
                                : null
                          ) : (
                            dieBeforeContact
                              ? <div className="text-red-400">→ You die before reaching melee range</div>
                              : meleeContactTime !== null
                                ? <div className="flex justify-between"><span className="text-muted-foreground">You start attacking at</span><span>t={round3(meleeContactTime)}s</span></div>
                                : null
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* ── Equal Cost ── */}
                  {versusMetrics.multiplier && versusMetrics.multiplier > 1 && (
                    <div className="space-y-1">
                      <div className="font-semibold text-primary uppercase tracking-wide text-[9px]">⚖️ Equal Cost</div>
                      <div className="pl-1 border-l-2 border-primary/40 space-y-0.5">
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Your units</span>
                          <span>{versusMetrics.multiplier}× (cost {versusMetrics.totalCost})</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Opponent units</span>
                          <span>{versusMetrics.opponentMultiplier}×</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Total opponent HP</span>
                          <span>{versusMetrics.opponentHp ?? effectiveHp}×{versusMetrics.opponentMultiplier} = {defenderTotalHp}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Total dmg/cycle</span>
                          <span>{round3(versusMetrics.effectiveDamagePerHit)}×{versusMetrics.multiplier} = {round3(attackerTotalDmg)}</span>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* ── Outcome ── */}
                  <div className="space-y-1">
                    <div className="font-semibold text-primary uppercase tracking-wide text-[9px]">🎯 Outcome</div>
                    {totalHitsToKill !== null ? (
                      killTimeline ? (
                        /* ── Timeline (chronology) — two-weapon / approach breakdown ── */
                        <div className="pl-1 border-l-2 border-primary/40 space-y-1.5">
                          {approachTimeline && approachTimeline.length > 0 && (
                            <div className="space-y-0.5">
                              <div className="text-blue-400 font-medium">🏹 Approche (pré-contact)</div>
                              {approachTimeline.map((e, i) => (
                                <div key={`a${i}`} className="flex justify-between font-mono">
                                  <span>t={round3(e.t)}s · {e.weapon}</span>
                                  <span className="text-muted-foreground">+{round3(e.dmg)}</span>
                                </div>
                              ))}
                              <div className="text-muted-foreground">→ cible {round3(defenderTotalHp)} → {round3(contactHp)} PV</div>
                            </div>
                          )}
                          <div className="space-y-0.5">
                            <div className="font-medium">⚔️ Contact</div>
                            {killTimeline.map((e, i) => {
                              const isKill = i === killTimeline.length - 1;
                              return (
                                <div key={`c${i}`} className={cn('flex justify-between font-mono', isKill && 'text-red-400 font-medium')}>
                                  <span>t={round3(e.t)}s · {e.weapon}</span>
                                  <span>+{round3(e.dmg)} → {round3(e.cum)}{isKill ? ` ☠ (${round3(contactHp)} PV)` : ''}</span>
                                </div>
                              );
                            })}
                          </div>
                          <div className="flex justify-between font-medium border-t border-border/50 pt-0.5">
                            <span>TTK{hasMovement && <span className="text-blue-400 font-normal"> (incl. mvt)</span>}{approachShots > 0 && <span className="text-blue-400 font-normal"> (contact)</span>}</span>
                            <span>{round3(versusMetrics.timeToKill)}s{killByWeapon ? ` (${killByWeapon.count}×${round3(killByWeapon.cycle)}s ${killByWeapon.name})` : ''}</span>
                          </div>
                        </div>
                      ) : (
                      <div className="pl-1 border-l-2 border-primary/40 space-y-0.5">
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Hits to kill{approachShots > 0 && <span className="text-blue-400 font-normal"> (incl. approach)</span>}</span>
                          {secHitsToKill !== undefined ? (
                            <span className="text-right">
                              {approachShots > 0 && <>{approachShots} approach{approachDmgTotal != null ? ` (${round3(approachDmgTotal)})` : ''} + </>}
                              {versusMetrics.hitsToKill} primary ({round3(primaryDmgTotal)}) + {secHitsToKill} secondary{secondaryDmgTotal != null ? ` (${round3(secondaryDmgTotal)})` : ''}
                              <span className="block text-muted-foreground">= {round3(totalDmgDealt)} dmg ≥ {defenderTotalHp} HP</span>
                            </span>
                          ) : (
                            <span>⌈{defenderTotalHp}/{round3(attackerTotalDmg || versusMetrics.effectiveDamagePerHit)}⌉ = {totalHitsToKill}</span>
                          )}
                        </div>
                        <div className="flex justify-between font-medium">
                          <span>TTK{hasMovement && <span className="text-blue-400 font-normal"> (incl. mvt)</span>}{approachShots > 0 && <span className="text-blue-400 font-normal"> (contact)</span>}</span>
                          <span>
                            {killByWeapon
                              ? `${killByWeapon.count}×${round3(killByWeapon.cycle)}s (${killByWeapon.name})`
                              : parsed.chargeWeapon && versusMetrics.hitsToKill !== null
                                ? versusMetrics.hitsToKill > 1
                                  ? `${round3(parsed.chargeWeapon.speed)}s + ${versusMetrics.hitsToKill - 1}×${cycleStr}`
                                  : `${round3(parsed.chargeWeapon.speed)}s`
                                : `${versusMetrics.hitsToKill}×${cycleStr}`
                            } = {round3(versusMetrics.timeToKill)}s
                          </span>
                        </div>
                      </div>
                      )
                    ) : (
                      <div className="text-muted-foreground italic pl-1">Cannot deal damage</div>
                    )}
                  </div>

                </div>
              )}

              <div id="tour-combat-results">
                <div className="grid grid-cols-2 gap-2 text-xs sm:gap-3 sm:text-sm">
                  <div className="space-y-2">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">DPS</span>
                      <span
                        className={cn('font-medium', getComparisonColor(
                          versusMetrics.dps ?? 0,
                          versusMetrics.opponentDps ?? undefined,
                          true
                        ).color)}
                        title={versusMetrics.formula}
                      >
                        {versusMetrics.dps ?? '—'}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">DPS/Cost</span>
                      <span
                        className={cn('font-medium', getComparisonColor(
                          versusMetrics.dpsPerCost ?? 0,
                          versusMetrics.opponentDpsPerCost ?? undefined,
                          true
                        ).color)}
                        title={versusMetrics.formula}
                      >
                        {versusMetrics.dpsPerCost ?? '—'}
                      </span>
                    </div>
                  </div>
                  <div className="space-y-2">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Hits to Kill</span>
                      <span
                        className={cn('font-medium', getComparisonColor(
                          totalHitsToKill ?? 0,
                          versusMetrics.opponentHitsToKill ?? undefined,
                          false
                        ).color)}
                        title={versusMetrics.formula}
                      >
                        {totalHitsToKill ?? '—'}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground" title="Time to Kill (s)">TTK (s)</span>
                      <span
                        className={cn('font-medium', getComparisonColor(
                          versusMetrics.timeToKill ?? 0,
                          versusMetrics.opponentTimeToKill ?? undefined,
                          false
                        ).color)}
                        title={versusMetrics.formula}
                      >
                        {versusMetrics.timeToKill ?? '—'}
                      </span>
                    </div>
                  </div>
                  {/* Error message removed - base stats always display */}
                </div>

                {versusMetrics.unitsToOS !== undefined && (
                  <div
                    className="mt-3 flex items-center gap-1.5 px-2.5 py-2 rounded-md border"
                    style={{ borderColor: 'rgba(200,168,75,0.4)', background: 'rgba(200,168,75,0.08)' }}
                    title="Number of your units needed to one-shot (kill in a single simultaneous volley) one opponent unit"
                  >
                    <span className="font-bold text-sm leading-none" style={{ color: '#c8a84b' }}>{versusMetrics.unitsToOS}</span>
                    <span className="text-xs" style={{ color: '#c8a84b' }}>unit{versusMetrics.unitsToOS > 1 ? 's' : ''} to one-shot</span>
                  </div>
                )}

                {/* Winner/loser stats — shown in both 1v1 and At Equal Cost modes */}
                {versusMetrics.winnerHpRemaining !== undefined && (
                <div id={side === 'left' ? 'tour-mc-stats' : undefined} className={`mt-3 p-2 rounded text-xs space-y-1 ${versusMetrics.isWinner ? 'bg-yellow-500/10 border border-yellow-500/20' : 'bg-orange-500/10 border border-orange-500/20'}`}>
                  <div className={`font-semibold flex justify-between ${versusMetrics.isWinner ? 'text-yellow-700 dark:text-yellow-300' : 'text-orange-700 dark:text-orange-300'}`}>
                    <span>{versusMetrics.isWinner ? '🏆 Winner Stats:' : '📊 Win Scenarios:'}</span>
                    {versusMetrics.winRate !== undefined && (
                      <span className={`font-normal ${versusMetrics.isWinner ? 'text-green-500' : 'text-orange-400'}`}>{Math.round(versusMetrics.winRate * 100)}% wins</span>
                    )}
                  </div>
                  {(() => {
                    const effectiveMultiplier = versusMetrics.multiplier && versusMetrics.multiplier > 1 ? versusMetrics.multiplier : 1;
                    const totalHp = effectiveMultiplier * effectiveHp;
                    const totalCost = versusMetrics.totalCost || 0;
                    const hpPercentage = totalHp > 0 ? ((versusMetrics.winnerHpRemaining / totalHp) * 100).toFixed(1) : '0';
                    const fmt = (val: number, std?: number) =>
                      (std !== undefined && std > 0) ? `${Math.round(val)} ±${Math.round(std)}` : String(Math.round(val));

                    return (
                      <>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">HP Remaining:</span>
                          <span className="font-medium">{fmt(versusMetrics.winnerHpRemaining, versusMetrics.winnerHpStd)} ({hpPercentage}%)</span>
                        </div>
                        {effectiveMultiplier > 1 && (
                          <>
                            <div className="flex justify-between">
                              <span className="text-muted-foreground">Units Remaining:</span>
                              <span className="font-medium">{fmt(versusMetrics.winnerUnitsRemaining!, versusMetrics.winnerUnitsStd)} ({((versusMetrics.winnerUnitsRemaining! / effectiveMultiplier) * 100).toFixed(1)}%)</span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-muted-foreground">Resource Saved:</span>
                              <span className="font-medium text-green-600">{fmt(versusMetrics.resourceDifference || 0, versusMetrics.resourceStd)} ({totalCost > 0 ? (((versusMetrics.resourceDifference || 0) / totalCost) * 100).toFixed(1) : '0'}%)</span>
                            </div>
                          </>
                        )}
                      </>
                    );
                  })()}
                </div>
                )}
              </div>

              {/* Loser units-to-win banner */}
              {versusMetrics.isLoser && (versusMetrics.loserUnitsToWinExceeded || (versusMetrics.loserUnitsToWin ?? 0) >= 2) && (() => {
                const exceeded = !!versusMetrics.loserUnitsToWinExceeded;
                const n = versusMetrics.loserUnitsToWin ?? 0;
                const shown = exceeded ? 10 : Math.min(n, 10);
                const overflow = exceeded ? 0 : n - 10;
                return (
                  <div className="mt-3 pl-2.5 pr-2 py-1.5 rounded-r text-xs" style={{ borderLeft: '2px solid #c8a84b99', background: 'rgba(200,168,75,0.06)' }}>
                    <div className="mb-1.5 flex items-center gap-1.5">
                      <span className="text-muted-foreground">Units to win : </span>
                      <span className="font-bold text-sm" style={{ color: '#c8a84b' }}>{exceeded ? 'More than 100' : n}</span>
                      {versusMetrics.loserUnitsToWinApprox && (
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-amber-500 border border-amber-500/40 rounded px-1 py-0.5">
                          approx.
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      {Array.from({ length: shown }).map((_, i) => (
                        <div
                          key={i}
                          style={{
                            width: 16, height: 16, borderRadius: 3,
                            background: '#c8a84b22', border: '1px solid #c8a84b88',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                          }}
                        >
                          <svg width="9" height="9" viewBox="0 0 10 10" fill="none">
                            <circle cx="5" cy="3" r="2" fill="#c8a84b" />
                            <rect x="1" y="5.5" width="8" height="4.5" rx="1" fill="#c8a84b" />
                          </svg>
                        </div>
                      ))}
                      {overflow > 0 && (
                        <span className="text-[10px]" style={{ color: '#c8a84b88' }}>+{overflow}</span>
                      )}
                      {exceeded && (
                        <span className="text-[10px]" style={{ color: '#c8a84b88' }}>+…</span>
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>
          );
        })()}
      </div>
      {mode === 'versus' && (
        <CardFooter className="pt-2">
          <div className="w-full rounded-md bg-muted/40 p-2 text-[11px] leading-tight">
            <div className="grid grid-cols-2 gap-2">
              <div>
                {primaryWeapon ? (
                  <>
                    <div className="flex justify-between"><span className="text-muted-foreground">Atk</span><span className={effectiveAttackDmg !== null ? 'text-orange-400' : undefined}>{effectiveAttackDmg !== null ? effectiveAttackDmg : Math.round(primaryWeapon.damage || 0)}{primaryWeapon.burst?.count && primaryWeapon.burst.count > 1 && primaryWeapon.burst.decay === undefined ? `×${primaryWeapon.burst.count}` : ''}{applicableBonus > 0 && ` + ${Math.round(applicableBonus * (versusDebuff < 1 ? versusDebuff : 1) * (1 - bonusDmgReduction))}`}</span></div>
                    {primaryWeapon.burst?.count && primaryWeapon.burst.count > 1 && primaryWeapon.burst.decay !== undefined && (
                      <div className="flex justify-end"><span className="text-muted-foreground text-xs italic">{Math.round((primaryWeapon.damage || 0) * primaryWeapon.burst.decay)}</span></div>
                    )}
                    {secondaryWeapons && secondaryWeapons.length > 0 && secondaryWeapons.map((w: any, i: number) => ( // eslint-disable-line @typescript-eslint/no-explicit-any
                      <div key={i} className="flex justify-end"><span>{(() => {
                        const applicableSecondaryBonus = computeApplicableBonus(w.modifiers || []);
                        const hasBurst = w.burst?.count && w.burst.count > 1;
                        const hasBonus = applicableSecondaryBonus > 0;
                        const base = Math.round(w.damage || 0);
                        if (hasBurst && hasBonus) return `(${base} + ${Math.round(applicableSecondaryBonus)}) ×${w.burst.count}`;
                        if (hasBurst) return `${base} ×${w.burst.count}`;
                        if (hasBonus) return `${base} + ${Math.round(applicableSecondaryBonus)}`;
                        return `${base}`;
                      })()}</span></div>
                    ))}
                    {(maxHpBonusFraction ?? 0) > 0 && (
                      <div className="flex justify-between"><span className="text-muted-foreground">+HP bonus</span><span>+{Math.round((maxHpBonusFraction ?? 0) * 100)}%</span></div>
                    )}
                    <div className="flex justify-between"><span className="text-muted-foreground">AS</span><span className={effectiveAttackSpeed !== null ? 'text-orange-400' : undefined}>{effectiveAttackSpeed !== null ? round3(effectiveAttackSpeed) + 's' : (primaryWeapon.speed ? round3(primaryWeapon.speed) + 's' : '—')}</span></div>
                    <div className="flex justify-between"><span className="text-muted-foreground">Range</span><span>{primaryWeapon.range?.max != null ? round3(primaryWeapon.range.max) : '—'}</span></div>
                  </>
                ) : (
                  <div className="text-muted-foreground italic">No weapon</div>
                )}
              </div>
              <div>
                <div className="flex justify-between"><span className="text-muted-foreground">HP</span><span>{effectiveHp}</span></div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Melee Armor</span>
                  <span
                    title={meleeVulnerability > 0 ? `+${meleeVulnerability}% melee damage taken (applied after armor)` : meleeResistanceRaw > 0 ? `${meleeResistanceRaw}% melee damage resistance (applied after armor)` : undefined}
                    className={meleeVulnerability > 0 ? 'underline decoration-dotted cursor-help text-orange-400' : meleeResistanceRaw > 0 ? 'underline decoration-dotted cursor-help' : undefined}>
                    {effectiveMeleeArmor !== null ? Math.round(effectiveMeleeArmor) : Math.round(meleeArmor)}
                  </span>
                </div>
                {meleeResistanceRaw > 0 && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Melee Resist.</span>
                    <span>{meleeResistanceRaw}%</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Ranged Armor</span>
                  <span
                    title={rangedResistance > 0 ? `${rangedResistance}% damage damage resistance (applied after armor)` : undefined}
                    className={rangedResistance > 0 ? 'underline decoration-dotted cursor-help' : undefined}>
                    {effectiveRangedArmor !== null ? Math.round(effectiveRangedArmor) : Math.round(rangedArmor)}
                  </span>
                </div>
                {movement && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Speed</span>
                    <span className={cn('flex items-center gap-1', getComparisonColor(movement.speed, compareSpeed).color)}>
                      {getComparisonColor(movement.speed, compareSpeed).symbol && <span className="text-[10px]">{getComparisonColor(movement.speed, compareSpeed).symbol}</span>}
                      {round3(movement.speed)}
                    </span>
                  </div>
                )}
              </div>
            </div>

            <div className="border-t border-border my-2" />

            <div className="flex justify-between">
              <span className="text-muted-foreground">Population</span>
              <span>{population || '—'}</span>
            </div>

            <div className="flex justify-between">
              <span className="text-muted-foreground">Total Cost</span>
              <span>{Math.round(totalCost)}</span>
            </div>

            <div className="flex justify-between">
              <span className="text-muted-foreground">Production Time</span>
              <span>{productionTime ? `${productionTime}s` : '—'}</span>
            </div>

            {/* Bonus integrated into the Atk line, section removed */}
          </div>
        </CardFooter>
      )}
    </Card>
  );
};
