import { AoE4Unit, UnifiedVariation, UnifiedWeapon, UnifiedArmor, UnifiedResistance, getArmorValue, getResistanceValue } from "@/data/unified-units";
import { allAbilities } from "@/data/unified-abilities";
import { allTechnologies, technologyAffectsUnit } from "@/data/unified-technologies";
import { innateHealthTiers } from "@/data/patches/abilities";

// Unified type to accept unit or modified variation
export interface CombatEntity {
  id: string;
  name: string;
  hitpoints: number;
  maxHitpoints?: number; // Actual maximum, before adding estimated healing or damage prevention.
  healthBonusPerHit?: number; // Hit-weighted damage after armor, for primary attacks only.
  weapons: UnifiedWeapon[];
  armor?: UnifiedArmor[];
  resistance?: UnifiedResistance[];
  costs: {
    food: number;
    wood: number;
    gold: number;
    stone: number;
    oliveoil?: number;
  };
  classes: string[];
  activeAbilities?: string[]; // IDs of active abilities
  activeTechs?: string[];     // IDs of active technologies (for class-conditional debuffs)
  baseId?: string;            // Base unit ID for select.id matching in tech effects
  moveSpeed: number; // tiles/s (movement.speed from unit data)
  healingRate?: number; // HP healed per hit the unit lands (e.g. Keshik: 3 HP/hit)
  healingRatePerSecond?: number; // HP healed per second (e.g. Triumph: 2 HP/s)
  armorPenetration?: number; // Enemy armor reduced by this amount on each hit (clamped ≥ 0)
  opponentAttackSpeedDebuff?: number; // Opponent's attack interval multiplied by (1 + value), e.g. 0.20 = 20% slower
  versusOpponentDamageDebuff?: number; // Multiplier on damage dealt by attackers (e.g. 0.8 = −20%); default 1
  opponentHealingRateDebuff?: number; // HP/s subtracted from opponent's healingRatePerSecond
  bonusDamageReduction?: number;      // Fraction [0,1] — incoming attacker bonus damage × (1 − value), clamped to [0,1]
  chargeBonusBurst?: number; // Burst count for first-hit bonus display (e.g. 2 daggers for Earl's Guard)
  chargeArmorType?: 'ranged' | 'none' | 'first-strike'; // 'ranged': charge uses ranged armor (dagger); 'none': charge ignores armor+resistance entirely (holy wrath); 'first-strike': label only, normal melee damage path
  continuousMovement?: boolean; // unit can move throughout entire attack cycle (e.g. Mangudai)
  selfDestructs?: boolean; // unit self-destructs on first hit — if hitsToKill > 1, it can never kill
  secondaryWeapons?: UnifiedWeapon[]; // additional weapons fired simultaneously (e.g. thunderclap-bombs)
  firstHitBlocked?: boolean; // defender absorbs first attack completely (0 damage, charge also nullified)
  postChargeMeleeBonus?: number; // melee attack bonus active from hit 2 onward only — subtracted from hit 1 (charge hit)
  chargeModifiers?: Array<{ target: { class: string[][] }; value: number }>; // class-specific bonus damage applied to the dagger/javelin hit (before ranged armor)
  maxHpBonusFraction?: number; // Bonus damage per hit = fraction × defender's max HP (bypasses armor/resistance)
  hpStartFraction?: number;    // Fraction of max HP the unit starts combat with (default 1; e.g. 0.9 = starts at 90% HP)
  dpsVsMeleeASCoeff?: number;  // Bonus DPS vs melee attackers = coeff / attacker.attackSpeed (bypasses armor)
}

export interface VersusMetrics {
  id: string;
  name: string;
  dps: number | null;
  dpsPerCost: number | null;
  hitsToKill: number | null;
  timeToKill: number | null; // seconds, rounded for display
  timeToKillExact?: number | null; // unrounded — used for HP-remaining calculation to avoid discrete-hit rounding artifacts
  effectiveDamagePerHit: number | null;
  firstHitDamage?: number; // per-unit first-hit damage (includes charge bonus); omitted when equal to effectiveDamagePerHit
  oneShotDamage?: number; // Opening damage without any future low-health bonus.
  bugAttackSpeed: boolean;
  cannotAttackUnits: boolean; // e.g. ram — attacks buildings only
  formula: string; // detailed description for tooltip
  dpsContact?: number; // DPS only active during contact (e.g. thorns from dpsVsMeleeASCoeff) — used by kiting to separate pre-contact vs contact phases
  approachShots?: number; // free shots fired by ranged unit during melee approach phase (not included in hitsToKill)
  secondaryHitsToKill?: number; // total secondary-weapon hits landed by kill time (discrete two-timeline sim); hitsToKill stays the PRIMARY count
  killByWeapon?: { name: string; count: number; cycle: number }; // set when a SECONDARY weapon lands the killing blow → TTK = count × cycle
  secondaryDamage?: number; // total contact damage dealt by secondary weapons up to kill time (discrete sim) — for the Outcome breakdown
  approachDamage?: number; // total damage dealt during the approach phase by this (ranged) unit's ranged weapon — for the Outcome breakdown
  killTimeline?: { t: number; weapon: string; dmg: number; cum: number }[]; // contact-phase event chronology up to & incl. the killing blow (discrete two-timeline sim). cum is vs CONTACT HP (post-approach)
  approachTimeline?: { t: number; weapon: string; dmg: number }[]; // approach-phase free-shot chronology (set on the ranged unit by computeVersus)
}

export interface VersusResult {
  attacker: VersusMetrics;
  defender: VersusMetrics; // metrics of B vs A
  winner: "draw" | "attacker" | "defender";
  winnerHpRemaining?: number;
  winnerUnitsRemaining?: number;
  resourceDifference?: number;
  mcDistribution?: MCDistribution;
}

export interface MCOutcomeStats {
  unitsMedian: number;
  unitsStd: number;
  hpMedian: number;
  hpStd: number;
  resourceMedian: number;
  resourceStd: number;
}

export interface MCDistribution {
  winRateA: number;
  winRateB: number;
  drawRate: number;
  iterations: number;
  durationMin?: number;
  durationMax?: number;
  whenAWins?: MCOutcomeStats;
  whenBWins?: MCOutcomeStats;
}

export interface MultiUnitModel {
  resolve(
    A: CombatEntity,
    B: CombatEntity,
    metricsA: VersusMetrics,
    metricsB: VersusMetrics,
    multipliers: { multA: number; multB: number; totalCostA: number; totalCostB: number },
  ): Pick<VersusResult, 'winner' | 'winnerHpRemaining' | 'winnerUnitsRemaining' | 'resourceDifference' | 'mcDistribution'>
}

function toCombatEntity(source: AoE4Unit | UnifiedVariation, activeAbilities?: string[]): CombatEntity {
  return {
    id: source.id,
    name: source.name,
    hitpoints: source.hitpoints,
    weapons: source.weapons || [],
    armor: source.armor || [],
    resistance: source.resistance,
    costs: source.costs,
    classes: source.classes || [],
    activeAbilities: activeAbilities || [],
    activeTechs: (source as any)._activeTechs || [],
    baseId: (source as any).baseId || source.id,
    moveSpeed: source.movement?.speed ?? 0,
    healingRate: (source as any).healingRate ?? 0, // eslint-disable-line @typescript-eslint/no-explicit-any
    healingRatePerSecond: (source as any).healingRatePerSecond ?? 0, // eslint-disable-line @typescript-eslint/no-explicit-any
    armorPenetration: (source as any).armorPenetration ?? 0, // eslint-disable-line @typescript-eslint/no-explicit-any
    opponentAttackSpeedDebuff: (source as any).opponentAttackSpeedDebuff ?? 0, // eslint-disable-line @typescript-eslint/no-explicit-any
    versusOpponentDamageDebuff: (source as any).versusOpponentDamageDebuff ?? 1, // eslint-disable-line @typescript-eslint/no-explicit-any
    opponentHealingRateDebuff: (source as any).opponentHealingRateDebuff ?? 0, // eslint-disable-line @typescript-eslint/no-explicit-any
    bonusDamageReduction: (source as any).bonusDamageReduction ?? 0, // eslint-disable-line @typescript-eslint/no-explicit-any
    chargeBonusBurst: (source as any).chargeBonusBurst ?? 1, // eslint-disable-line @typescript-eslint/no-explicit-any
    chargeArmorType: (source as any).chargeArmorType, // eslint-disable-line @typescript-eslint/no-explicit-any
    continuousMovement: (source as any).continuousMovement ?? false, // eslint-disable-line @typescript-eslint/no-explicit-any
    selfDestructs: (source as any).selfDestructs ?? false, // eslint-disable-line @typescript-eslint/no-explicit-any
    secondaryWeapons: (source as any).secondaryWeapons ?? [], // eslint-disable-line @typescript-eslint/no-explicit-any
    firstHitBlocked: (source as any).firstHitBlocked ?? false, // eslint-disable-line @typescript-eslint/no-explicit-any
    postChargeMeleeBonus: (source as any).postChargeMeleeBonus ?? 0, // eslint-disable-line @typescript-eslint/no-explicit-any
    chargeModifiers: (source as any).chargeModifiers, // eslint-disable-line @typescript-eslint/no-explicit-any
    maxHpBonusFraction: (source as any).maxHpBonusFraction ?? 0, // eslint-disable-line @typescript-eslint/no-explicit-any
    hpStartFraction: (source as any).hpStartFraction ?? 1, // eslint-disable-line @typescript-eslint/no-explicit-any
    dpsVsMeleeASCoeff: (source as any).dpsVsMeleeASCoeff ?? 0, // eslint-disable-line @typescript-eslint/no-explicit-any
  };
}

function totalCost(entity: CombatEntity): number {
  const c = entity.costs;
  return c.food + c.wood + c.gold + c.stone + (c.oliveoil || 0);
}

const ARCHER_TRAVEL_TIME = 0.67;

// Determines whether the entity is gunpowder (ignores ranged armor when firing)
function isGunpowder(entity: CombatEntity, weapon?: UnifiedWeapon): boolean {
  if (!weapon) return false;
  return entity.classes.some(c => c.toLowerCase().includes("gunpowder"));
}

function isArcher(entity: CombatEntity): boolean {
  return entity.classes.some(c => c.toLowerCase() === "archer");
}

// Determines whether armor should be ignored (siege, gunpowder, or weapon.type === 'siege')
function shouldIgnoreArmor(attacker: CombatEntity, weapon?: UnifiedWeapon): boolean {
  if (!weapon) return false;
  if (weapon.type === "siege") return true;
  // Common siege classes
  const siegeClasses = ["siege", "siege_range", "siege_tower", "ram", "catapult", "trebuchet_counterweight"];
  if (attacker.classes.some(c => siegeClasses.includes(c.toLowerCase()))) return true;
  return false;
}

// Computes the versus debuff multiplier applied by the defender's abilities/techs on the attacker
export function getVersusDebuffMultiplier(attackerClasses: string[], defenderAbilities: string[], defenderTechs?: string[], defenderBaseId?: string): number {
  if ((!defenderAbilities || defenderAbilities.length === 0) && (!defenderTechs || defenderTechs.length === 0)) return 1.0;

  let multiplier = 1.0;
  const attackerClassesLower = attackerClasses.map(c => c.toLowerCase());

  function applyClassDebuff(effects: any[]) {
    for (const effect of effects) {
      if (effect.property !== 'versusOpponentDamageDebuff') continue;
      if (effect.effect !== 'multiply') continue;
      const raw = effect.attackerClass ?? effect.select?.class;
      if (!raw) continue;

      const groups: string[][] = Array.isArray(raw) && raw.some((v: any) => Array.isArray(v))
        ? raw
        : [raw];

      const matches = groups.some((group: string[]) => {
        if (!Array.isArray(group)) return false;
        return group.every(req => attackerClassesLower.includes(req.toLowerCase()));
      });

      if (matches) {
        multiplier *= effect.value;
      }
    }
  }

  // Ability-based debuffs
  for (const abilityId of defenderAbilities) {
    const ability = allAbilities.find(a => a.id === abilityId);
    if (!ability || !ability.effects) continue;
    applyClassDebuff(ability.effects);
  }

  // Tech-based class-conditional debuffs (attackerClass path)
  if (defenderTechs && defenderTechs.length > 0) {
    for (const techId of defenderTechs) {
      const tech = allTechnologies.find(t => t.id === techId);
      if (!tech || !tech.effects) continue;

      for (const effect of tech.effects as any[]) {
        if (effect.property !== 'versusOpponentDamageDebuff') continue;
        if (effect.effect !== 'multiply') continue;
        if (!effect.attackerClass) continue;

        // When select.id is present, verify the defender unit matches
        if (effect.select?.id && defenderBaseId) {
          if (!effect.select.id.some((id: string) => id.toLowerCase() === defenderBaseId.toLowerCase())) continue;
        }

        // When requiredTech is present, the effect only fires if that tech is also active
        if (effect.requiredTech && !defenderTechs.includes(effect.requiredTech)) continue;

        const groups: string[][] = Array.isArray(effect.attackerClass) && effect.attackerClass.some((v: any) => Array.isArray(v))
          ? effect.attackerClass
          : [effect.attackerClass];

        const matches = groups.some((group: string[]) => {
          if (!Array.isArray(group)) return false;
          return group.every((req: string) => attackerClassesLower.includes(req.toLowerCase()));
        });

        if (matches) {
          multiplier *= effect.value;
        }
      }
    }
  }

  return multiplier;
}

// Computes the effective damage per hit from attacker to defender
function computeEffectiveDamage(attacker: CombatEntity, defender: CombatEntity, chargeBonus: number = 0, isFirstAttack: boolean = false, weaponOverride?: UnifiedWeapon): { value: number; base: number; bonus: number; armorApplied: number; weapon?: UnifiedWeapon; debuffMultiplier?: number; cannotAttack?: boolean; resistanceApplied?: number } {
  // Ram (and similar units): can only attack buildings
  const RAM_CLASSES = ["ram", "workshop_ram"];
  if (attacker.classes.some(c => RAM_CLASSES.includes(c.toLowerCase()))) {
    return { value: 0, base: 0, bonus: 0, armorApplied: 0, cannotAttack: true };
  }

  // On the first attack, use the charge weapon if the unit has one AND charge ability is active
  const hasChargeAbility = attacker.activeAbilities?.includes('charge-attack') ?? false;
  const chargeWeapon = (!weaponOverride && isFirstAttack && hasChargeAbility) ? getChargeWeapon(attacker) : undefined;
  const weapon = weaponOverride ?? chargeWeapon ?? attacker.weapons[0];
  if (!weapon) return { value: 1, base: 0, bonus: 0, armorApplied: 0, weapon }; // No weapon -> minimal

  const baseDamage = weapon.damage || 0;
  // Post-charge buff (royal-knight/jeanne-darc-knight): only active from hit 2 onward — subtract it from the charge hit
  const postChargeBonus = attacker.postChargeMeleeBonus ?? 0;
  const effectiveBaseDamage = (isFirstAttack && chargeBonus > 0 && postChargeBonus > 0 && weapon.type === 'melee')
    ? Math.max(0, baseDamage - postChargeBonus)
    : baseDamage;

  // Number of projectiles (burst)
  const burstCount = weapon.burst?.count || 1;

  // Add charge bonus ONLY on the first attack, and only when NOT using the charge weapon directly
  // (when chargeWeapon is used, its damage already IS the charge — no bonus on top)
  const chargeBonus_applied = (isFirstAttack && !chargeWeapon) ? chargeBonus : 0;

  // Applicable bonuses: AND logic per group. Each entry of mod.target.class:
  // - If it is a simple array ["infantry","light"] => requires all these classes (AND)
  // - If it is an array of arrays [["light","gunpowder","infantry"],["cavalry","melee"]] => OR between groups, AND within each group.
  // NOTE: "siegeAttack" bonuses apply like all other normal bonuses (since data unification)
  let bonusDamage = 0;
  if (weapon.modifiers && defender.classes && defender.classes.length > 0) {
    const defenderClassesLower = defender.classes.map(c => c.toLowerCase());
    // Build a set containing all defender classes plus the individual parts of compound classes.
    // e.g. "light_melee_infantry" also adds "light", "melee", "infantry" so that raw modifier
    // targets encoded as [["light","melee","infantry"]] match correctly.
    // Tokens that must match the full class name — not extracted from compound classes.
    // "building" would otherwise falsely match units with class names like "golden_age_tier_3_building_abb".
    const EXACT_ONLY_TOKENS = new Set(['building']);
    const expandedTokens = new Set<string>();
    for (const cls of defenderClassesLower) {
      expandedTokens.add(cls);
      if (cls.includes('_')) {
        const parts = cls.split('_');
        // Identify negated tokens: any token immediately following "non"
        // e.g. "find_non_siege_land_military" → "siege" is negated, must NOT be added
        const negatedTokens = new Set<string>();
        for (let i = 0; i < parts.length - 1; i++) {
          if (parts[i] === 'non') negatedTokens.add(parts[i + 1]);
        }
        for (const part of parts) {
          if (part && part !== 'non' && !negatedTokens.has(part) && !EXACT_ONLY_TOKENS.has(part)) {
            expandedTokens.add(part);
          }
        }
      }
    }
    for (const mod of weapon.modifiers) {
      // Apply normal modifiers and siegeAttack (property is just a label, not a reason to ignore)
      // if (mod.property === "siegeAttack") continue; // REMOVED: siegeAttack must be applied like the others

      const spec = mod.target?.class;
      if (!spec) continue;

      // Normalize into an array of groups
      const groups: string[][] = Array.isArray(spec) && spec.some(v => Array.isArray(v))
        ? (spec as unknown as string[][])
        : [spec as unknown as string[]];

      const applicable = groups.some(group => {
        if (!Array.isArray(group)) return false;
        return group.every(req => {
          const r = req.toLowerCase();
          // The condition is satisfied if: all required classes are present individually
          // OR if they appear as parts of a composite class
          return expandedTokens.has(r);
        });
      });
      if (applicable) {
        bonusDamage += mod.value;
      }
    }
  }

  // Determine which armor to apply
  let armorValue = 0;
  // Siege-type weapons ignore all armor; melee/non-siege classes (ram, etc.) also bypass via shouldIgnoreArmor.
  // Ranged-type weapons always apply ranged armor regardless of attacker classes (springald, ribauldequin, gunpowder...).
  if (weapon.type !== "siege" && (weapon.type === "ranged" || !shouldIgnoreArmor(attacker, weapon))) {
    if (weapon.type === "melee") {
      armorValue = getArmorValue(defender as unknown as AoE4Unit, "melee");
    } else {
      armorValue = getArmorValue(defender as unknown as AoE4Unit, "ranged");
    }
    // Armor penetration: attacker reduces effective enemy armor (floor at 0)
    if (attacker.armorPenetration) {
      armorValue = Math.max(0, armorValue - attacker.armorPenetration);
    }
  }

  // chargeArmorType: 'ranged' → dagger path (ranged armor/resistance); 'none' → flat bonus ignoring all armor+resistance
  const isDaggerCharge = chargeBonus_applied > 0 && attacker.chargeArmorType === 'ranged';
  const isStrikeCharge = chargeBonus_applied > 0 && attacker.chargeArmorType === 'none';
  const chargeInPrimary = (isDaggerCharge || isStrikeCharge) ? 0 : chargeBonus_applied;

  // Apply defender's bonus damage reduction (fraction [0,1] — multiplicative, e.g. 0.5 = −50%)
  if (bonusDamage > 0 && (defender.bonusDamageReduction ?? 0) > 0) {
    bonusDamage *= (1 - Math.min(1, defender.bonusDamageReduction!));
  }

  // Damage per projectile: (effectiveBaseDamage + bonus + chargeBonus - armor) * burst
  // Armor is applied to each projectile individually
  let damagePerProjectile = effectiveBaseDamage + bonusDamage + chargeInPrimary - armorValue;

  // Apply versus debuffs (e.g. Camel Unease, Ruinous Blinding)
  const debuffMultiplier = getVersusDebuffMultiplier(attacker.classes, defender.activeAbilities || [], defender.activeTechs, defender.baseId)
    * (defender.versusOpponentDamageDebuff ?? 1);
  if (debuffMultiplier !== 1.0) {
    damagePerProjectile = damagePerProjectile * debuffMultiplier;
  }

  // Apply the defender's resistance (positive = damage reduction, negative = vulnerability)
  const resistancePct = getResistanceValue(defender as unknown as AoE4Unit, weapon.type);
  let resistanceApplied: number | undefined;
  if (resistancePct !== 0) {
    damagePerProjectile = damagePerProjectile * (1 - resistancePct / 100);
    resistanceApplied = resistancePct;
  }

  // Gunpowder-specific resistance: applies when attacker has gunpowder class (e.g. handcannoneer)
  if (isGunpowder(attacker, weapon)) {
    const gpResistance = getResistanceValue(defender as unknown as AoE4Unit, 'gunpowder');
    if (gpResistance !== 0) {
      damagePerProjectile = damagePerProjectile * (1 - gpResistance / 100);
      resistanceApplied = (resistanceApplied ?? 0) + gpResistance;
    }
  }

  const clampedPerProjectile = damagePerProjectile < 1 ? 1 : damagePerProjectile;
  const burstDecay = weapon.burst?.decay;
  let totalPrimary: number;
  if (burstDecay !== undefined && burstCount > 1) {
    // Secondary bolts: base × decay, no bonus damage, same armor + debuff + resistance
    let decayDmg = effectiveBaseDamage * burstDecay - armorValue;
    if (debuffMultiplier !== 1.0) decayDmg *= debuffMultiplier;
    if (resistancePct !== 0) decayDmg *= (1 - resistancePct / 100);
    if (isGunpowder(attacker, weapon)) {
      const gpRes = getResistanceValue(defender as unknown as AoE4Unit, 'gunpowder');
      if (gpRes !== 0) decayDmg *= (1 - gpRes / 100);
    }
    const clampedDecay = decayDmg < 1 ? 1 : decayDmg;
    totalPrimary = clampedPerProjectile + (burstCount - 1) * clampedDecay;
  } else {
    totalPrimary = clampedPerProjectile * burstCount;
  }

  // Dagger charge: computed separately with ranged armor + ranged resistance (clamped to 0, not 1)
  let daggerExtra = 0;
  if (isDaggerCharge) {
    const daggerBurst = attacker.chargeBonusBurst ?? 1;
    const perDagger = chargeBonus_applied / daggerBurst;
    let chargeModBonus = 0;
    if (attacker.chargeModifiers?.length && defender.classes?.length) {
      const defTokens = new Set<string>();
      for (const cls of defender.classes) {
        const lc = cls.toLowerCase();
        defTokens.add(lc);
        const parts = lc.split('_');
        const negated = new Set<string>();
        for (let i = 0; i < parts.length - 1; i++) {
          if (parts[i] === 'non') negated.add(parts[i + 1]);
        }
        for (const p of parts) {
          if (p && p !== 'non' && !negated.has(p)) defTokens.add(p);
        }
      }
      for (const mod of attacker.chargeModifiers) {
        if (mod.target.class.some(g => g.every(r => defTokens.has(r.toLowerCase())))) {
          chargeModBonus += mod.value;
        }
      }
    }
    const rangedArmorVal = getArmorValue(defender as unknown as AoE4Unit, 'ranged');
    const rangedResPct = getResistanceValue(defender as unknown as AoE4Unit, 'ranged');
    const perDaggerEff = Math.max(0, perDagger + chargeModBonus - rangedArmorVal);
    daggerExtra = perDaggerEff * daggerBurst * (rangedResPct !== 0 ? (1 - rangedResPct / 100) : 1);
  }

  // Holy wrath (strike): flat bonus, no armor, no resistance
  const strikeExtra = isStrikeCharge ? chargeBonus_applied : 0;

  // Max-HP bonus damage: bypasses armor and resistance (e.g. Kanabo Samurai +6% enemy max HP)
  const hpBonus = (attacker.maxHpBonusFraction ?? 0) > 0 ? attacker.maxHpBonusFraction! * (defender.maxHitpoints ?? defender.hitpoints) : 0;
  const healthBonus = !weaponOverride && weapon === attacker.weapons[0] ? attacker.healthBonusPerHit ?? 0 : 0;
  const totalDamage = totalPrimary + daggerExtra + strikeExtra + hpBonus + healthBonus;

  return { value: totalDamage, base: effectiveBaseDamage * burstCount, bonus: (bonusDamage + chargeInPrimary) * burstCount + hpBonus, armorApplied: armorValue, weapon, debuffMultiplier: debuffMultiplier !== 1.0 ? debuffMultiplier : undefined, resistanceApplied };
}

function round(value: number, decimals: number): number {
  const f = Math.pow(10, decimals);
  return Math.round(value * f) / f;
}

// A weighted hit can put an exact kill one floating-point step above an integer.
function hitsNeeded(hp: number, damage: number) {
  return Math.ceil(round(hp / damage, 10));
}

// ─── Seeded PRNG (Mulberry32) ────────────────────────────────────────────────
// Used by all MC models so results are reproducible across runs.
// Call seedRng(MC_SEED) at the start of each resolve() to reset state.

let _rngState = 0;
function seedRng(seed: number): void { _rngState = seed >>> 0; }
function rng(): number {
  _rngState = (_rngState + 0x6D2B79F5) >>> 0;
  let z = Math.imul(_rngState ^ (_rngState >>> 15), 1 | _rngState);
  z = Math.imul(z ^ (z >>> 7), 61 | z) ^ z;
  return ((z ^ (z >>> 14)) >>> 0) / 0x100000000;
}
const MC_SEED = 42;

// ─── Movement & Kiting ───────────────────────────────────────────────────────

export const START_DISTANCE = 5; // default starting distance in tiles (configurable later)

function isRangedUnit(entity: CombatEntity): boolean {
  return entity.weapons[0]?.type === 'ranged';
}

function getMaxRange(entity: CombatEntity): number {
  const allWeapons = [...entity.weapons, ...(entity.secondaryWeapons ?? [])];
  return Math.max(0, ...allWeapons.map(w => w.range?.max ?? 0));
}

// The weapon actually used at range during the approach/kiting phase = the longest-range weapon
// (primary or secondary). For pure ranged units this is weapons[0] (so callers are unchanged);
// for hybrid melee-primary + ranged-secondary units (e.g. melee weapon + bow) it returns the
// ranged secondary, so approach free-shots use the bow's cadence/damage instead of the melee weapon.
function getRangedWeapon(entity: CombatEntity): UnifiedWeapon | undefined {
  const allWeapons = [...entity.weapons, ...(entity.secondaryWeapons ?? [])];
  let best: UnifiedWeapon | undefined;
  let bestRange = -1;
  for (const w of allWeapons) {
    const r = w.range?.max ?? 0;
    if (r > bestRange) { bestRange = r; best = w; }
  }
  return best;
}

function getRetreatTime(entity: CombatEntity): number {
  // The unit can move during winddown (end of attack animation) AND reload.
  const d = entity.weapons[0]?.durations;
  return (d?.winddown ?? 0) + (d?.reload ?? 0);
}

function canPermanentlyKite(ranged: CombatEntity, melee: CombatEntity): boolean {
  const hasMeleeCharge = melee.activeAbilities?.includes('charge-attack') ?? false;
  const effectiveMeleeSpeed = hasMeleeCharge ? melee.moveSpeed * 1.2 : melee.moveSpeed;
  if (ranged.continuousMovement && ranged.moveSpeed > effectiveMeleeSpeed) return true;
  const attackCycle = (getRangedWeapon(ranged)?.speed ?? ranged.weapons[0]?.speed ?? 0) * (1 + (melee.opponentAttackSpeedDebuff ?? 0));
  if (attackCycle <= 0 || effectiveMeleeSpeed <= 0) return false;
  const delta = ranged.moveSpeed * getRetreatTime(ranged) - effectiveMeleeSpeed * attackCycle;
  return delta >= 0;
}

/**
 * Returns the charge weapon for units that have one (knight, merc_ghulam).
 * Detection: class-based (knight / merc_ghulam) + heuristic — secondary melee weapon
 * with higher damage than the primary (the charge weapon hits harder than normal).
 * Falls back to undefined if no such weapon is found (e.g. ghulam uses chargeBonus instead).
 */
function getChargeWeapon(entity: CombatEntity): UnifiedWeapon | undefined {
  const isChargeClass = entity.classes.some(c => {
    const lc = c.toLowerCase();
    return lc === 'knight' || lc === 'merc_ghulam';
  });
  if (!isChargeClass) return undefined;
  const primary = entity.weapons[0];
  if (!primary) return undefined;
  // Secondary melee weapon with strictly higher damage = charge weapon
  return entity.weapons.slice(1).find(w => w.type === 'melee' && w.damage > primary.damage);
}

/**
 * Adjusts both metrics for movement / kiting based on starting distance d0.
 *
 * Scenarios:
 *   Ranged vs Ranged  → add shared approach time to both TTKs (no kiting).
 *   Melee  vs Melee   → unchanged (existing model kept).
 *   Ranged vs Melee   → kiting: ranged fires then retreats during reload.
 *     - if ranged can permanently out-run melee → melee TTK = null (never reaches).
 *     - otherwise → compute approach + kiting phases, pre-contact hits, contact time.
 */
function applyKitingToMetrics(
  metricsA: VersusMetrics,
  metricsB: VersusMetrics,
  A: CombatEntity,
  B: CombatEntity,
  d0: number = START_DISTANCE,
  AnoTimer?: CombatEntity,
  timedDurationA?: number,
  BnoTimer?: CombatEntity,
  timedDurationB?: number,
): { adjustedA: VersusMetrics; adjustedB: VersusMetrics } {
  const A_isRanged = isRangedUnit(A);
  const B_isRanged = isRangedUnit(B);

  // ── Ranged vs Ranged ──────────────────────────────────────────────────────
  if (A_isRanged && B_isRanged) {
    const closingSpeed = A.moveSpeed + B.moveSpeed;
    if (closingSpeed <= 0) return { adjustedA: metricsA, adjustedB: metricsB };

    const t_approach = Math.max(0, d0 - Math.min(getMaxRange(A), getMaxRange(B))) / closingSpeed;
    if (t_approach <= 0) return { adjustedA: metricsA, adjustedB: metricsB };

    const note = `+${round(t_approach, 1)}s approach`;
    return {
      adjustedA: {
        ...metricsA,
        timeToKill: metricsA.timeToKill !== null ? round(metricsA.timeToKill + t_approach, 1) : null,
        timeToKillExact: metricsA.timeToKillExact !== null && metricsA.timeToKillExact !== undefined ? metricsA.timeToKillExact + t_approach : metricsA.timeToKillExact,
        formula: metricsA.formula + ` [Movement: ${note}]`,
      },
      adjustedB: {
        ...metricsB,
        timeToKill: metricsB.timeToKill !== null ? round(metricsB.timeToKill + t_approach, 1) : null,
        timeToKillExact: metricsB.timeToKillExact !== null && metricsB.timeToKillExact !== undefined ? metricsB.timeToKillExact + t_approach : metricsB.timeToKillExact,
        formula: metricsB.formula + ` [Movement: ${note}]`,
      },
    };
  }

  // ── Melee vs Melee ────────────────────────────────────────────────────────
  if (!A_isRanged && !B_isRanged) {
    return { adjustedA: metricsA, adjustedB: metricsB };
  }

  // ── Ranged vs Melee (or Melee vs Ranged) ──────────────────────────────────
  const isAranged = A_isRanged;
  const ranged = isAranged ? A : B;
  const melee = isAranged ? B : A;
  const mRanged = isAranged ? metricsA : metricsB;
  const mMelee = isAranged ? metricsB : metricsA;

  const rangeMax = getMaxRange(ranged);
  const retreatTime = getRetreatTime(ranged); // winddown + reload: phases where the unit can move
  const speedRanged = ranged.moveSpeed;
  const speedMelee = melee.moveSpeed;
  const attackCycle = (getRangedWeapon(ranged)?.speed ?? ranged.weapons[0]?.speed ?? 0) * (1 + (melee.opponentAttackSpeedDebuff ?? 0));

  // All melee units with charge ability active get a 20% speed boost until their first attack
  const hasMeleeCharge = melee.activeAbilities?.includes('charge-attack') ?? false;
  const CHARGE_SPEED_MULTIPLIER = 1.2; // +20% speed boost for all melee units with charge ability
  const effectiveMeleeSpeed = hasMeleeCharge ? speedMelee * CHARGE_SPEED_MULTIPLIER : speedMelee;
  // Charge weapon (extra damage on first hit): only for knight / merc_ghulam
  const meleeChargeWeapon = hasMeleeCharge ? getChargeWeapon(melee) : undefined;

  if (attackCycle <= 0 || effectiveMeleeSpeed <= 0) {
    return { adjustedA: metricsA, adjustedB: metricsB };
  }

  // Net gap change per attack cycle (positive = ranged gains distance, negative = melee gains).
  // During one cycle: ranged retreats for (winddown + reload) → +speedRanged*retreatTime
  //                   melee advances for attackCycle          → -effectiveMeleeSpeed*attackCycle
  const delta = speedRanged * retreatTime - effectiveMeleeSpeed * attackCycle;

  // ── Continuous movement override (e.g. Mangudai) ─────────────────────────
  if (ranged.continuousMovement && speedRanged > effectiveMeleeSpeed) {
    const note = `melee (${round(speedMelee, 2)} t/s) cannot catch ${ranged.name} (shoots while moving at ${round(speedRanged, 2)} t/s)`;
    const newMRanged: VersusMetrics = {
      ...mRanged,
      formula: mRanged.formula + ` [Kiting: continuous movement — ${note}]`,
    };
    const newMMelee: VersusMetrics = {
      ...mMelee,
      dps: null,
      dpsPerCost: null,
      hitsToKill: null,
      timeToKill: null,
      effectiveDamagePerHit: null,
      formula: mMelee.formula + ` [Kiting: ${note}]`,
    };
    return isAranged
      ? { adjustedA: newMRanged, adjustedB: newMMelee }
      : { adjustedA: newMMelee, adjustedB: newMRanged };
  }

  // ── Melee can NEVER catch ranged ──────────────────────────────────────────
  if (delta >= 0) {
    const note = `melee (${round(speedMelee, 2)} t/s) cannot catch ranged kiting at ${round(speedRanged, 2)} t/s`;
    const newMRanged: VersusMetrics = {
      ...mRanged,
      formula: mRanged.formula + ` [Kiting: ranged permanently out of reach — ${note}]`,
    };
    // Melee can never deal damage: null out all combat stats
    const newMMelee: VersusMetrics = {
      ...mMelee,
      dps: null,
      dpsPerCost: null,
      hitsToKill: null,
      timeToKill: null,
      effectiveDamagePerHit: null,
      formula: mMelee.formula + ` [Kiting: ${note}]`,
    };
    return isAranged
      ? { adjustedA: newMRanged, adjustedB: newMMelee }
      : { adjustedA: newMMelee, adjustedB: newMRanged };
  }

  // ── Melee can catch ranged ────────────────────────────────────────────────
  const meleeNoTimer = isAranged ? BnoTimer : AnoTimer;
  const timedDurationMelee = isAranged ? timedDurationB : timedDurationA;
  const d_approach = Math.max(0, d0 - rangeMax);
  let t_approach: number;
  if (meleeNoTimer && timedDurationMelee !== undefined && d_approach > 0) {
    const normalMeleeSpeed = meleeNoTimer.moveSpeed;
    const d_in_duration = effectiveMeleeSpeed * timedDurationMelee;
    t_approach = (normalMeleeSpeed > 0 && d_in_duration < d_approach)
      ? timedDurationMelee + (d_approach - d_in_duration) / normalMeleeSpeed
      : d_approach / effectiveMeleeSpeed;
  } else {
    t_approach = d_approach / effectiveMeleeSpeed;
  }
  const wRangedApproach = getRangedWeapon(ranged)?.durations?.windup ?? 0;
  const approachTravelTimeKite = isArcher(ranged) ? ARCHER_TRAVEL_TIME : 0;
  const shotsDeadlineKite = t_approach - approachTravelTimeKite;
  const freeHits = attackCycle > 0 && shotsDeadlineKite >= wRangedApproach
    ? Math.floor((shotsDeadlineKite - wRangedApproach) / attackCycle) + 1
    : 0;
  const d_kite_start = Math.min(d0, rangeMax); // distance at start of kiting
  const absDelta = Math.abs(delta);
  const n_kite = absDelta > 0 ? Math.ceil(d_kite_start / absDelta) : 0;
  const t_kite = n_kite * attackCycle;
  const contactTime = t_approach + t_kite;
  const preContactHits = freeHits + n_kite;

  // Ranged TTK: determine which phase melee dies in
  const hitsToKill = mRanged.hitsToKill;
  let newTTKranged: number | null = mRanged.timeToKill;
  let newTTKrangedExact: number | null = mRanged.timeToKillExact ?? mRanged.timeToKill;
  if (hitsToKill !== null && attackCycle > 0) {
    if (hitsToKill <= freeHits) {
      // Dies during approach
      newTTKrangedExact = hitsToKill * attackCycle;
      newTTKranged = round(newTTKrangedExact, 1);
    } else if (hitsToKill <= preContactHits) {
      // Dies during kiting
      newTTKrangedExact = t_approach + (hitsToKill - freeHits) * attackCycle;
      newTTKranged = round(newTTKrangedExact, 1);
    } else {
      // Dies during close combat
      // When thorns DPS is active (dpsContact > 0), it only applies from contactTime onward.
      // Remaining HP is bolt-damage-based (pre-contact had no thorns); contact phase uses full combined DPS.
      if (mRanged.dpsContact && mRanged.dps && mRanged.effectiveDamagePerHit) {
        const remainingHP = (hitsToKill - preContactHits) * mRanged.effectiveDamagePerHit;
        newTTKrangedExact = contactTime + remainingHP / mRanged.dps;
        newTTKranged = round(newTTKrangedExact, 1);
      } else {
        newTTKrangedExact = contactTime + (hitsToKill - preContactHits) * attackCycle;
        newTTKranged = round(newTTKrangedExact, 1);
      }
    }
  }

  const meleeDiesBeforeContact = hitsToKill !== null && hitsToKill <= preContactHits;

  // Melee TTK: can only deal damage after contact
  // First hit uses charge weapon speed (if any), subsequent hits use primary weapon speed
  const meleAttackCycle = melee.weapons[0]?.speed ?? 0;
  // Charging melee without a charge weapon (spearman, horseman) pre-load windup during sprint → first hit at t=0
  const isMeleeChargingMelee = !meleeChargeWeapon && hasMeleeCharge && (melee.weapons[0]?.type === 'melee');
  const meleeFirstHitSpeed = meleeChargeWeapon ? (meleeChargeWeapon.speed || meleAttackCycle) : isMeleeChargingMelee ? 0 : meleAttackCycle;
  const newTTKmeleeExact: number | null = meleeDiesBeforeContact
    ? null
    : (mMelee.hitsToKill !== null && meleAttackCycle > 0
      ? contactTime + meleeFirstHitSpeed + (mMelee.hitsToKill - 1) * meleAttackCycle
      : null);
  const newTTKmelee: number | null = newTTKmeleeExact !== null ? round(newTTKmeleeExact, 1) : null;

  const chargeSpeedNote = hasMeleeCharge ? ` [charge ×${CHARGE_SPEED_MULTIPLIER} speed]` : '';
  const kitingNote = `approach ${round(t_approach, 1)}s (+${freeHits} free hits)${chargeSpeedNote} · kiting ${round(t_kite, 1)}s (+${n_kite} hits) · contact t=${round(contactTime, 1)}s`;

  const newMRanged: VersusMetrics = {
    ...mRanged,
    timeToKill: newTTKranged,
    timeToKillExact: newTTKrangedExact,
    formula: mRanged.formula + ` [Kiting: ${kitingNote}]`,
  };
  const newMMelee: VersusMetrics = {
    ...mMelee,
    timeToKill: newTTKmelee,
    timeToKillExact: newTTKmeleeExact,
    formula: mMelee.formula + ` [${meleeDiesBeforeContact ? 'Dies before contact' : `contact at t=${round(contactTime, 1)}s`}]`,
  };

  return isAranged
    ? { adjustedA: newMRanged, adjustedB: newMMelee }
    : { adjustedA: newMMelee, adjustedB: newMRanged };
}

function attackTiming(attacker: CombatEntity, defender: CombatEntity, weapon?: UnifiedWeapon) {
  const charging = attacker.activeAbilities?.includes('charge-attack');
  const chargeWeapon = charging ? getChargeWeapon(attacker) : undefined;
  const rawSpeed = weapon?.speed || 0;
  const asDebuffFactor = 1 + (defender.opponentAttackSpeedDebuff ?? 0);
  const attackSpeed = rawSpeed * asDebuffFactor;
  // Charging melee without a dedicated charge weapon pre-loads the first hit during the sprint.
  const isChargingMelee = !chargeWeapon && charging && weapon?.type === 'melee';
  const firstHitSpeed = (chargeWeapon?.speed || (isChargingMelee ? 0 : rawSpeed)) * asDebuffFactor;
  return { chargeWeapon, rawSpeed, asDebuffFactor, attackSpeed, isChargingMelee, firstHitSpeed };
}

function computeMetrics(
  attacker: CombatEntity,
  defender: CombatEntity,
  chargeBonus: number = 0,
  attackerMultiplier: number = 1,
  defenderMultiplier: number = 1,
  discreteTTK: boolean = false,
  attackerNoTimer?: CombatEntity,
  timedDurationAttacker?: number,
  defenderNoTimer?: CombatEntity,
  timedDurationDefender?: number,
): VersusMetrics {
  const firstAttackData = computeEffectiveDamage(attacker, defender, chargeBonus, true);
  const normalAttackData = computeEffectiveDamage(attacker, defender, 0, false);
  const weapon = normalAttackData.weapon;
  const healthText = attacker.healthBonusPerHit ? ` + Low HP(${round(attacker.healthBonusPerHit, 3)})` : '';
  const { chargeWeapon, rawSpeed, asDebuffFactor, attackSpeed, isChargingMelee, firstHitSpeed } = attackTiming(attacker, defender, weapon);
  const hasChargeWeapon = !!chargeWeapon;
  const bugAttackSpeed = rawSpeed <= 0;
  let dps: number | null = null;
  let hitsToKill: number | null = null;
  let timeToKill: number | null = null;
  let exactTimeToKill: number | null = null;
  let dpsPerCost: number | null = null;
  let thornsDPS = 0;
  let secondaryHitsToKill: number | undefined;
  let killByWeapon: { name: string; count: number; cycle: number } | undefined;
  let secondaryDamage: number | undefined;
  let killTimeline: { t: number; weapon: string; dmg: number; cum: number }[] | undefined;

  // First-hit block (Deflective Armor): defender absorbs first attack completely (0 damage).
  // The charge still executes — post-charge buff activates normally from hit 2 onward.
  if (defender.firstHitBlocked && !bugAttackSpeed) {
    const chargeBlockedNormal = normalAttackData.value;
    const totalDefHP = defender.hitpoints * (defender.hpStartFraction ?? 1) * defenderMultiplier;
    const normalCycle = chargeBlockedNormal * attackerMultiplier;
    let secNormalDPS = 0;
    for (const secWeapon of (attacker.secondaryWeapons || [])) {
      if (!secWeapon.speed || secWeapon.speed <= 0) continue;
      const secData = computeEffectiveDamage(attacker, defender, 0, false, secWeapon);
      secNormalDPS += secData.value / secWeapon.speed;
    }
    const effectiveNormalCycle = normalCycle + secNormalDPS * attackSpeed;
    if (effectiveNormalCycle > 0) {
      const normalHTK = hitsNeeded(totalDefHP, effectiveNormalCycle);
      hitsToKill = 1 + normalHTK;
      exactTimeToKill = firstHitSpeed + normalHTK * attackSpeed;
      timeToKill = round(exactTimeToKill, 1);
      dps = round(totalDefHP / timeToKill, 2);
    }
    // Two-phase correction: attacker timed ability (e.g. ability-royal-knight-charge-damage duration:5)
    // expires before the fight ends. Hit 1 is blocked; Phase 1 damage starts from hit 2.
    if (attackerNoTimer && timedDurationAttacker !== undefined && exactTimeToKill !== null && exactTimeToKill > timedDurationAttacker && !attacker.selfDestructs) {
      const noTimerData = computeEffectiveDamage(attackerNoTimer, defender, 0, false);
      const noTimerDmgPerHit = noTimerData.value * attackerMultiplier;
      const noTimerAS = (noTimerData.weapon?.speed ?? rawSpeed) * asDebuffFactor;
      const normalDmgPerHit = chargeBlockedNormal * attackerMultiplier;
      if (noTimerDmgPerHit > 0 && noTimerAS > 0 && (noTimerDmgPerHit !== normalDmgPerHit || noTimerAS !== attackSpeed)) {
        const hitsInDuration = firstHitSpeed <= timedDurationAttacker
          ? 1 + Math.floor((timedDurationAttacker - firstHitSpeed) / attackSpeed)
          : 0;
        const dmgInDuration = Math.max(0, hitsInDuration - 1) * normalDmgPerHit;
        if (dmgInDuration < totalDefHP) {
          const remainingHP = totalDefHP - dmgInDuration;
          const remainingHits = Math.ceil(remainingHP / noTimerDmgPerHit);
          hitsToKill = hitsInDuration + remainingHits;
          exactTimeToKill = (hitsInDuration > 0 ? firstHitSpeed + (hitsInDuration - 1) * attackSpeed : 0)
            + remainingHits * noTimerAS;
          timeToKill = round(exactTimeToKill, 1);
          dps = round(totalDefHP / timeToKill, 2);
        }
      }
    }
    if (attacker.selfDestructs && hitsToKill !== null && hitsToKill > 1) {
      hitsToKill = null; timeToKill = null; exactTimeToKill = null; dps = null;
    }
    const cost = totalCost(attacker);
    dpsPerCost = cost > 0 ? round((chargeBlockedNormal / attackSpeed) / cost, 2) : null;
    const debuffTxt = normalAttackData.debuffMultiplier ? ` × ${normalAttackData.debuffMultiplier} (debuff)` : '';
    return {
      id: attacker.id, name: attacker.name,
      dps, dpsPerCost, hitsToKill, timeToKill, timeToKillExact: exactTimeToKill,
      effectiveDamagePerHit: chargeBlockedNormal,
      firstHitDamage: 0,
      bugAttackSpeed: false, cannotAttackUnits: false,
      formula: `Deflect + Effective = max(1, (Base(${normalAttackData.base}) + Bonus(${normalAttackData.bonus}) - Armor(${normalAttackData.armorApplied}))${debuffTxt})${healthText} = ${chargeBlockedNormal}; DPS = ${dps}`,
    };
  }

  if (!bugAttackSpeed) {
    const totalDefenderHP = defender.hitpoints * (defender.hpStartFraction ?? 1) * defenderMultiplier;

    if (chargeBonus > 0 || hasChargeWeapon) {
      const firstCycleDamage = firstAttackData.value * attackerMultiplier;
      const normalCycleDamage = normalAttackData.value * attackerMultiplier;

      if (firstCycleDamage >= totalDefenderHP) {
        hitsToKill = 1;
        exactTimeToKill = firstHitSpeed;
        timeToKill = round(exactTimeToKill, 1);
      } else {
        const additionalHits = hitsNeeded(totalDefenderHP - firstCycleDamage, normalCycleDamage);
        hitsToKill = 1 + additionalHits;
        exactTimeToKill = firstHitSpeed + additionalHits * attackSpeed;
        timeToKill = round(exactTimeToKill, 1);
      }
      const totalDamage = firstCycleDamage + (hitsToKill - 1) * normalCycleDamage;
      const totalTime = firstHitSpeed + (hitsToKill - 1) * attackSpeed;
      dps = round(totalDamage / totalTime, 2);
    } else {
      const unitDPS = round(normalAttackData.value / attackSpeed, 2);
      dps = round(unitDPS * attackerMultiplier, 2);
      hitsToKill = hitsNeeded(totalDefenderHP, normalAttackData.value * attackerMultiplier);
      // isChargingMelee units fire their first hit at t=0 (firstHitSpeed=0), so TTK = (N-1) × AS
      exactTimeToKill = isChargingMelee
        ? firstHitSpeed + (hitsToKill - 1) * attackSpeed
        : hitsToKill * attackSpeed;
      timeToKill = round(exactTimeToKill, 1);
    }

    // Defender self-healing: heals healingRate HP per hit it lands
    const defenderHealPerHit = defender.healingRate ?? 0;
    if (defenderHealPerHit > 0 && dps !== null) {
      const defenderAttackSpeed = (defender.weapons[0]?.speed ?? 0) * (1 + (attacker.opponentAttackSpeedDebuff ?? 0));
      const healPerS = defenderAttackSpeed > 0 ? defenderHealPerHit / defenderAttackSpeed : 0;
      const netDPS = dps - healPerS;
      if (netDPS <= 0) {
        hitsToKill = null;
        timeToKill = null; exactTimeToKill = null;
      } else {
        const totalDefHP = defender.hitpoints * (defender.hpStartFraction ?? 1) * defenderMultiplier;
        hitsToKill = Math.ceil(totalDefHP / (netDPS * attackSpeed));
        exactTimeToKill = firstHitSpeed + (hitsToKill - 1) * attackSpeed;
        timeToKill = round(exactTimeToKill, 1);
      }
    }

    // Secondary weapons
    if (attacker.secondaryWeapons && attacker.secondaryWeapons.length > 0 && attackSpeed > 0) {
      const secStreams = attacker.secondaryWeapons
        .filter(w => !!w.speed && w.speed > 0)
        .map((w) => ({
          name: w.name ?? 'Secondary',
          cycle: w.speed as number,
          dmg: computeEffectiveDamage(attacker, defender, 0, false, w).value * attackerMultiplier,
          nextTime: w.speed as number, // first secondary hit lands after one full cycle
          hits: 0,
        }));
      const totalSecDPS = secStreams.reduce((s, w) => s + w.dmg / w.cycle, 0);
      if (totalSecDPS > 0) {
        if (discreteTTK) {
          // Discrete model (versus): event-driven two-timeline simulation. The primary weapon and
          // each secondary weapon fire on their own cadence; the killing blow is the first hit (from
          // ANY weapon) whose cumulative damage reaches the defender's HP. So TTK can be a multiple
          // of the PRIMARY cycle OR a SECONDARY cycle — whichever lands the kill first.
          // firstAttackData already includes charge/bleed bonus, so the first primary hit is preserved.
          const totalDefHP = defender.hitpoints * (defender.hpStartFraction ?? 1) * defenderMultiplier;
          const firstCycleDamage = firstAttackData.value * attackerMultiplier;
          const normalCycleDamage = normalAttackData.value * attackerMultiplier;
          const primaryName = weapon?.name ?? 'Primary';
          const timeline: { t: number; weapon: string; dmg: number; cum: number }[] = [];
          let priHitsFired = 0;
          let priNextTime = firstHitSpeed;
          let cum = 0;
          let killTime: number | null = null;
          const MAX_EVENTS = 100000;
          for (let i = 0; i < MAX_EVENTS; i++) {
            // Next event = earliest pending hit across primary + secondaries (ties → primary)
            let nextT = priNextTime;
            let nextSec = -1;
            for (let s = 0; s < secStreams.length; s++) {
              if (secStreams[s].nextTime < nextT) { nextT = secStreams[s].nextTime; nextSec = s; }
            }
            let evtWeapon: string;
            let evtDmg: number;
            if (nextSec === -1) {
              evtDmg = priHitsFired === 0 ? firstCycleDamage : normalCycleDamage;
              evtWeapon = primaryName;
              cum += evtDmg;
              priHitsFired++;
              priNextTime = firstHitSpeed + priHitsFired * attackSpeed;
            } else {
              const sw = secStreams[nextSec];
              evtDmg = sw.dmg;
              evtWeapon = sw.name;
              cum += sw.dmg;
              sw.hits++;
              sw.nextTime += sw.cycle;
            }
            timeline.push({ t: nextT, weapon: evtWeapon, dmg: evtDmg, cum });
            if (cum >= totalDefHP) {
              killTime = nextT;
              if (nextSec !== -1) {
                const sw = secStreams[nextSec];
                killByWeapon = { name: sw.name, count: sw.hits, cycle: sw.cycle };
              }
              break;
            }
          }
          if (killTime !== null) {
            exactTimeToKill = killTime;
            timeToKill = round(killTime, 1);
            // hitsToKill stays the PRIMARY hit count (downstream: kiting phase detection, per-hit healing)
            hitsToKill = priHitsFired;
            secondaryHitsToKill = secStreams.reduce((n, w) => n + w.hits, 0);
            secondaryDamage = secStreams.reduce((n, w) => n + w.hits * w.dmg, 0);
            dps = round((normalCycleDamage / attackSpeed) + totalSecDPS, 2);
            // Cap stored events so a high-HP grind doesn't bloat the payload (card truncates anyway)
            killTimeline = timeline.length > 24 ? [...timeline.slice(0, 12), ...timeline.slice(-12)] : timeline;
          }
        } else {
          // Continuous model (equal cost): add secondary DPS then TTK = HP / combinedDPS.
          dps = round((dps ?? 0) + totalSecDPS, 2);
          if (dps > 0) {
            exactTimeToKill = (defender.hitpoints * defenderMultiplier) / dps;
            timeToKill = round(exactTimeToKill, 1);
            hitsToKill = Math.ceil(timeToKill / attackSpeed);
          }
        }
      }
    }

    // Attacker's bleed: adds fixed DPS to effective attack (e.g. Zornhau: 2 HP/s)
    const bleedDPS = attacker.opponentHealingRateDebuff ?? 0;
    if (bleedDPS !== 0 && dps !== null) {
      dps = round(dps + bleedDPS, 2);
      const totalDefHP = defender.hitpoints * (defender.hpStartFraction ?? 1) * defenderMultiplier;
      if (dps > 0) {
        hitsToKill = attackSpeed > 0 ? Math.ceil(totalDefHP / (dps * attackSpeed)) : null;
        exactTimeToKill = hitsToKill !== null ? firstHitSpeed + (hitsToKill - 1) * attackSpeed : null;
        timeToKill = exactTimeToKill !== null ? round(exactTimeToKill, 1) : null;
      } else {
        hitsToKill = null;
        timeToKill = null; exactTimeToKill = null;
      }
    }

    // Thorns DPS: bonus damage against melee attackers = coeff / defender.attackSpeed (bypasses armor).
    // hitsToKill intentionally NOT updated — keeps actual projectile count for kiting phase determination.
    // dpsContact carries the thorns component; adjustForKiting uses it to handle pre-contact vs contact phases.
    const thornCoeff = attacker.dpsVsMeleeASCoeff ?? 0;
    if (thornCoeff > 0 && dps !== null) {
      const defenderAS = (defender.weapons[0]?.speed ?? 0) * (1 + (attacker.opponentAttackSpeedDebuff ?? 0));
      if (defenderAS > 0 && defender.classes.some(c => c.toLowerCase() === 'melee')) {
        thornsDPS = thornCoeff / defenderAS;
        dps = round(dps + thornsDPS, 2);
        const totalDefHP = defender.hitpoints * (defender.hpStartFraction ?? 1) * defenderMultiplier;
        if (dps > 0) {
          exactTimeToKill = totalDefHP / dps;
          timeToKill = round(exactTimeToKill, 1);
        }
      }
    }

    // Defender per-second healing/self-damage (Triumph: +2 HP/s; Militia: −1 HP/s)
    const defenderHealPerSecond = defender.healingRatePerSecond ?? 0;
    if (defenderHealPerSecond !== 0 && dps !== null && timeToKill !== null) {
      const totalDefHP = defender.hitpoints * (defender.hpStartFraction ?? 1) * defenderMultiplier;
      const netDPS = dps - defenderHealPerSecond;
      if (netDPS <= 0) {
        hitsToKill = null;
        timeToKill = null; exactTimeToKill = null;
      } else {
        hitsToKill = attackSpeed > 0 ? Math.ceil(totalDefHP / (netDPS * attackSpeed)) : null;
        exactTimeToKill = hitsToKill !== null ? firstHitSpeed + (hitsToKill - 1) * attackSpeed : null;
        timeToKill = exactTimeToKill !== null ? round(exactTimeToKill, 1) : null;
      }
    }

    const cost = totalCost(attacker);
    dpsPerCost = cost > 0 && dps !== null ? round(dps / cost, 2) : null;
  }

  // Special case: self-destructing unit (e.g. demolition ship) — only kills if hitsToKill === 1
  if (attacker.selfDestructs && hitsToKill !== null && hitsToKill > 1) {
    hitsToKill = null;
    timeToKill = null; exactTimeToKill = null;
    dps = null;
  }

  // Phase-based duration correction: attacker ability expires before the fight ends.
  // Phase 1 (0 → timedDurationAttacker): attacker uses full ability stats.
  // Phase 2 (remainder): attacker uses base stats without the timed ability.
  if (attackerNoTimer && timedDurationAttacker !== undefined && timeToKill !== null && timeToKill > timedDurationAttacker && !bugAttackSpeed && !attacker.selfDestructs) {
    const noTimerData = computeEffectiveDamage(attackerNoTimer, defender, 0, false);
    const noTimerDmgPerHit = noTimerData.value * attackerMultiplier;
    const noTimerAttackSpeed = (noTimerData.weapon?.speed ?? rawSpeed) * asDebuffFactor;
    const normalDmgPerHit = normalAttackData.value * attackerMultiplier;
    if (noTimerDmgPerHit > 0 && noTimerAttackSpeed > 0 && (noTimerDmgPerHit !== normalDmgPerHit || noTimerAttackSpeed !== attackSpeed)) {
      const totalDefHP = defender.hitpoints * (defender.hpStartFraction ?? 1) * defenderMultiplier;
      // Account for firstHitSpeed: first hit lands at firstHitSpeed, not attackSpeed
      const hitsInDuration = firstHitSpeed <= timedDurationAttacker
        ? 1 + Math.floor((timedDurationAttacker - firstHitSpeed) / attackSpeed)
        : 0;
      const firstDmgPerHit = firstAttackData.value * attackerMultiplier;
      // Hit 1 carries the charge bonus (includes holy wrath); remaining hits are normal
      const dmgInDuration = hitsInDuration >= 1
        ? firstDmgPerHit + (hitsInDuration - 1) * normalDmgPerHit
        : 0;
      if (dmgInDuration < totalDefHP) {
        const remainingHP = totalDefHP - dmgInDuration;
        const remainingHits = Math.ceil(remainingHP / noTimerDmgPerHit);
        hitsToKill = hitsInDuration + remainingHits;
        // Time = firstHitSpeed + (hitsInDuration-1) normal cycles + remainingHits noTimer cycles
        exactTimeToKill = (hitsInDuration > 0 ? firstHitSpeed + (hitsInDuration - 1) * attackSpeed : 0)
          + remainingHits * noTimerAttackSpeed;
        timeToKill = round(exactTimeToKill, 1);
        dps = round((dmgInDuration + remainingHits * noTimerDmgPerHit) / timeToKill, 2);
      }
    }
  }

  // Phase-based duration correction: defender timed resistance/armor expires before the fight ends.
  // Phase 1 (0 → timedDurationDefender): attacker hits defender with boosted stats (lower damage).
  // Phase 2 (remainder): attacker hits defender without timed stats (higher damage).
  if (defenderNoTimer && timedDurationDefender !== undefined && timeToKill !== null && timeToKill > timedDurationDefender && !bugAttackSpeed && !attacker.selfDestructs) {
    const noTimerDefData = computeEffectiveDamage(attacker, defenderNoTimer, 0, false);
    const noTimerDefDmgPerHit = noTimerDefData.value * attackerMultiplier;
    const phase1DmgPerHit = normalAttackData.value * attackerMultiplier;
    if (noTimerDefDmgPerHit > 0 && attackSpeed > 0 && noTimerDefDmgPerHit !== phase1DmgPerHit) {
      const totalDefHP = defender.hitpoints * (defender.hpStartFraction ?? 1) * defenderMultiplier;
      // Account for firstHitSpeed: first hit lands at firstHitSpeed, not attackSpeed
      const hitsInDuration = firstHitSpeed <= timedDurationDefender
        ? 1 + Math.floor((timedDurationDefender - firstHitSpeed) / attackSpeed)
        : 0;
      const firstDmgPerHit = firstAttackData.value * attackerMultiplier;
      const dmgInDuration = hitsInDuration >= 1
        ? firstDmgPerHit + (hitsInDuration - 1) * phase1DmgPerHit
        : 0;
      if (dmgInDuration < totalDefHP) {
        const remainingHP = totalDefHP - dmgInDuration;
        const remainingHits = Math.ceil(remainingHP / noTimerDefDmgPerHit);
        hitsToKill = hitsInDuration + remainingHits;
        // Attacker speed unchanged across phases — just firstHitSpeed offset
        exactTimeToKill = (hitsInDuration > 0 ? firstHitSpeed + (hitsInDuration - 1) * attackSpeed : 0)
          + remainingHits * attackSpeed;
        timeToKill = round(exactTimeToKill, 1);
        dps = round(totalDefHP / timeToKill, 2);
      }
    }
  }

  // Phase-based duration correction: defender timed healingRate expires before the fight ends.
  // Phase 1 (0 → timedDurationDefender): defender heals at the timed rate (reducing effective attacker DPS).
  // Phase 2 (remainder): defender heals at the base rate (without timed ability).
  if (defenderNoTimer && timedDurationDefender !== undefined && timeToKill !== null && timeToKill > timedDurationDefender && !bugAttackSpeed && !attacker.selfDestructs) {
    const phase1HealRate = defender.healingRate ?? 0;
    const phase2HealRate = defenderNoTimer.healingRate ?? 0;
    if (phase1HealRate !== phase2HealRate && attackSpeed > 0) {
      const defenderAS = (defender.weapons[0]?.speed ?? 0) * (1 + (attacker.opponentAttackSpeedDebuff ?? 0));
      const rawDmgPerHit = normalAttackData.value * attackerMultiplier;
      const totalDefHP = defender.hitpoints * (defender.hpStartFraction ?? 1) * defenderMultiplier;
      const hitsInDuration = firstHitSpeed <= timedDurationDefender
        ? 1 + Math.floor((timedDurationDefender - firstHitSpeed) / attackSpeed)
        : 0;
      const phase1Time = hitsInDuration > 0 ? firstHitSpeed + (hitsInDuration - 1) * attackSpeed : 0;
      const healPerS1 = defenderAS > 0 ? phase1HealRate / defenderAS : 0;
      const healPerS2 = defenderAS > 0 ? phase2HealRate / defenderAS : 0;
      const netDmgPhase1 = hitsInDuration * rawDmgPerHit - phase1Time * healPerS1;
      if (netDmgPhase1 < totalDefHP) {
        const remainingHP = totalDefHP - netDmgPhase1;
        const netDmgPerHitPhase2 = rawDmgPerHit - healPerS2 * attackSpeed;
        if (netDmgPerHitPhase2 > 0) {
          const remainingHits = Math.ceil(remainingHP / netDmgPerHitPhase2);
          hitsToKill = hitsInDuration + remainingHits;
          exactTimeToKill = phase1Time + remainingHits * attackSpeed;
          timeToKill = round(exactTimeToKill, 1);
          dps = round(totalDefHP / timeToKill, 2);
        }
      }
    }
  }

  // Special case: attacker cannot attack units (e.g. ram)
  if (normalAttackData.cannotAttack) {
    return {
      id: attacker.id,
      name: attacker.name,
      dps: null,
      dpsPerCost: null,
      hitsToKill: null,
      timeToKill: null,
      effectiveDamagePerHit: null,
      bugAttackSpeed: false,
      cannotAttackUnits: true,
      formula: 'Cannot attack units (buildings only)',
    };
  }

  const debuffText = normalAttackData.debuffMultiplier ? ` × ${normalAttackData.debuffMultiplier} (debuff)` : '';
  const isBleedUnit = attacker.classes.some(c => c.toLowerCase() === 'kipchak_archer');
  const isDaggerUnit = attacker.classes.some(c => c.toLowerCase() === 'lancaster_champion');
  const isStrikeUnit = attacker.chargeArmorType === 'none';
  const isFirstStrikeUnit = attacker.chargeArmorType === 'first-strike';
  const chargeLabel = isFirstStrikeUnit ? 'First Strike' : isStrikeUnit ? 'Strike' : isBleedUnit ? 'Bleed' : isDaggerUnit ? 'Dagger' : 'Charge';
  const chargeBonusBurst = attacker.chargeBonusBurst ?? 1;
  const chargeBonusDisplay = chargeBonusBurst > 1
    ? `${Math.round(chargeBonus / chargeBonusBurst)}×${chargeBonusBurst}`
    : String(chargeBonus);
  const chargeText = chargeBonus > 0 ? ` + ${chargeLabel}(${chargeBonusDisplay})` : '';
  const chargeWeaponText = hasChargeWeapon
    ? ` [1st hit: ${chargeWeapon!.name} (${firstAttackData.value} dmg, t=${round(firstHitSpeed, 3)}s)]`
    : '';
  const resistanceText = normalAttackData.resistanceApplied ? ` × (1 - ${normalAttackData.resistanceApplied}% resistance)` : '';
  const formula = attackerMultiplier > 1
    ? `${attackerMultiplier} × [Effective = max(1, (Base(${normalAttackData.base}) + Bonus(${normalAttackData.bonus})${chargeText} - Armor(${normalAttackData.armorApplied}))${resistanceText})${healthText} = ${normalAttackData.value}] vs ${defenderMultiplier} defenders` + (weapon ? `; Total DPS = ${dps}` : "") + chargeWeaponText
    : `Effective = max(1, (Base(${normalAttackData.base}) + Bonus(${normalAttackData.bonus})${chargeText} - Armor(${normalAttackData.armorApplied}))${resistanceText}${debuffText})${healthText} = ${normalAttackData.value}` + (weapon ? `; DPS = ${dps}` : "") + chargeWeaponText;

  return {
    id: attacker.id,
    name: attacker.name,
    dps,
    dpsPerCost,
    hitsToKill,
    timeToKill,
    timeToKillExact: exactTimeToKill,
    effectiveDamagePerHit: normalAttackData.value,
    ...(attacker.healthBonusPerHit && !hasChargeWeapon ? { oneShotDamage: firstAttackData.value - attacker.healthBonusPerHit } : {}),
    ...(firstAttackData.value !== normalAttackData.value ? { firstHitDamage: firstAttackData.value } : {}),
    bugAttackSpeed,
    cannotAttackUnits: false,
    formula,
    ...(thornsDPS > 0 ? { dpsContact: thornsDPS } : {}),
    ...(secondaryHitsToKill !== undefined ? { secondaryHitsToKill } : {}),
    ...(killByWeapon ? { killByWeapon } : {}),
    ...(secondaryDamage !== undefined ? { secondaryDamage } : {}),
    ...(killTimeline ? { killTimeline } : {}),
  };
}

// Computes the multiplier to equalize costs (± 10%)
export function calculateEqualCostMultipliers(costA: number, costB: number): { multA: number; multB: number; totalCostA: number; totalCostB: number } {
  if (costA <= 0 || costB <= 0) {
    return { multA: 1, multB: 1, totalCostA: costA, totalCostB: costB };
  }

  // Find the multiplier that equalizes costs (with 10% tolerance)
  // We look for integers multA and multB such that: |multA * costA - multB * costB| <= 0.10 * max(multA * costA, multB * costB)
  // Strategy: search for the best pair (multA, multB) within a reasonable range
  let bestMultA = 1;
  let bestMultB = 1;
  let bestDiff = Infinity;

  // Limit the search to reasonable multipliers (1 to 50 for instance)
  const maxMult = 50;

  for (let mA = 1; mA <= maxMult; mA++) {
    const targetCost = mA * costA;
    // Find the best mB
    const idealMB = targetCost / costB;
    const mB1 = Math.floor(idealMB);
    const mB2 = Math.ceil(idealMB);

    for (const mB of [mB1, mB2]) {
      if (mB < 1) continue;
      const totalA = mA * costA;
      const totalB = mB * costB;
      const maxTotal = Math.max(totalA, totalB);
      const diff = Math.abs(totalA - totalB);
      const tolerance = maxTotal * 0.10;

      // Check whether it is within tolerance and better than the previous best
      if (diff <= tolerance && diff < bestDiff) {
        bestDiff = diff;
        bestMultA = mA;
        bestMultB = mB;
      }
    }
  }

  return {
    multA: bestMultA,
    multB: bestMultB,
    totalCostA: bestMultA * costA,
    totalCostB: bestMultB * costB
  };
}

// Returns actual damage dealt by attacker to defender over a given duration,
// modelling hits discretely: first hit (with charge bonus) then normal hits.
// Secondary weapons are approximated as continuous DPS.
// When attackerNoTimer + timedDurationAttacker are provided, applies a two-phase correction:
// Phase 1 (0 → timedDurationAttacker): timed stats; Phase 2: noTimer stats.
function computeDamageInTime(
  attacker: CombatEntity,
  defender: CombatEntity,
  chargeBonus: number,
  duration: number,
  attackerNoTimer?: CombatEntity,
  timedDurationAttacker?: number,
): number {
  const firstData = computeEffectiveDamage(attacker, defender, chargeBonus, true);
  const normalData = computeEffectiveDamage(attacker, defender, 0, false);
  const { attackSpeed, firstHitSpeed } = attackTiming(attacker, defender, normalData.weapon);
  if (attackSpeed <= 0) return 0;
  const attackerTravelTime = isArcher(attacker) ? ARCHER_TRAVEL_TIME : 0;
  const effectiveDuration = duration - attackerTravelTime;
  if (effectiveDuration < firstHitSpeed) return 0;
  const totalAdditionalHits = Math.floor((effectiveDuration - firstHitSpeed) / attackSpeed);
  const firstHitDamage = defender.firstHitBlocked ? 0 : firstData.value;
  const normalDmgPerHit = normalData.value;

  // Two-phase correction: attacker's timed ability expires before the fight ends
  if (attackerNoTimer && timedDurationAttacker !== undefined && timedDurationAttacker < duration) {
    const noTimerNormalData = computeEffectiveDamage(attackerNoTimer, defender, 0, false);
    const noTimerDmgPerHit = noTimerNormalData.value;
    if (noTimerDmgPerHit !== normalDmgPerHit) {
      const effTimedDur = timedDurationAttacker - attackerTravelTime;
      // Hits whose shot lands at or before effTimedDur belong to Phase 1
      const hitsP1 = effTimedDur < firstHitSpeed
        ? 0
        : 1 + Math.floor((effTimedDur - firstHitSpeed) / attackSpeed);
      const hitsP2 = Math.max(0, (1 + totalAdditionalHits) - hitsP1);
      let total: number;
      if (hitsP1 >= 1) {
        total = firstHitDamage + (hitsP1 - 1) * normalDmgPerHit + hitsP2 * noTimerDmgPerHit;
      } else {
        // Timed ability expires before first hit — all hits use noTimer stats
        const noTimerFirstData = computeEffectiveDamage(attackerNoTimer, defender, chargeBonus, true);
        const noTimerFirstHitDamage = defender.firstHitBlocked ? 0 : noTimerFirstData.value;
        total = noTimerFirstHitDamage + (hitsP2 - 1) * noTimerDmgPerHit;
      }
      for (const secWeapon of (attacker.secondaryWeapons ?? [])) {
        if (!secWeapon.speed || secWeapon.speed <= 0) continue;
        const secData = computeEffectiveDamage(attacker, defender, 0, false, secWeapon);
        total += (secData.value / secWeapon.speed) * duration;
      }
      return total + (attacker.opponentHealingRateDebuff ?? 0) * duration;
    }
  }

  let total = firstHitDamage + totalAdditionalHits * normalDmgPerHit;
  for (const secWeapon of (attacker.secondaryWeapons ?? [])) {
    if (!secWeapon.speed || secWeapon.speed <= 0) continue;
    const secData = computeEffectiveDamage(attacker, defender, 0, false, secWeapon);
    total += (secData.value / secWeapon.speed) * duration;
  }
  return total + (attacker.opponentHealingRateDebuff ?? 0) * duration;
}

const healthTechs = allTechnologies.filter(tech => tech.healthTiers);

// Estimate one low-health window per matchup, before group multipliers. Neither side sees the other's estimate.
function applyHealthBasedAbilities(A: CombatEntity, B: CombatEntity, chargeA: number, chargeB: number) {
  function scale(unit: CombatEntity, enemy: CombatEntity, charge: number, enemyCharge: number): CombatEntity {
    const tech = healthTechs.find(t => unit.activeTechs?.includes(t.id) && technologyAffectsUnit(t, unit.classes, unit.baseId));
    const tiers = tech?.healthTiers ?? innateHealthTiers[unit.baseId];
    if (!tiers?.length) return unit;

    const weapon = unit.weapons[0];
    const hp = unit.hitpoints * (unit.hpStartFraction ?? 1);
    const incoming = computeEffectiveDamage(enemy, unit);
    const { attackSpeed: enemyCycle, firstHitSpeed: firstIncoming } = attackTiming(enemy, unit, incoming.weapon);
    const { attackSpeed: cycle, firstHitSpeed: firstSwing, chargeWeapon } = attackTiming(unit, enemy, weapon);
    if (incoming.value <= 0 || enemyCycle <= 0 || cycle <= 0) return unit;

    const firstDamage = unit.firstHitBlocked ? 0 : computeEffectiveDamage(enemy, unit, enemyCharge, true).value;
    const hitsThrough = (time: number) => Math.max(0, 1 + Math.floor((time - firstSwing) / cycle));

    // The crossing hit uses the previous stats. Keep its overshoot, including lethal hits.
    function crossing(below: number) {
      const threshold = unit.hitpoints * below;
      if (hp < threshold) return { time: 0, remaining: hp, hits: 0 };
      const extra = Math.max(0, Math.floor((hp - firstDamage - threshold) / incoming.value) + 1);
      const time = firstIncoming + extra * enemyCycle;
      return { time, remaining: hp - firstDamage - extra * incoming.value, hits: hitsThrough(time) };
    }
    const first = tiers[0];
    const { time: start, remaining, hits: before } = crossing(first.below);
    if (remaining <= 0) return unit;

    const normal = computeEffectiveDamage(unit, enemy).value;
    const skipFirst = enemy.firstHitBlocked || chargeWeapon ? 1 : 0;
    let hits = Math.max(before, skipFirst);
    let enemyHp = enemy.hitpoints * (enemy.hpStartFraction ?? 1);
    if (hits) {
      const opening = enemy.firstHitBlocked ? 0 : computeEffectiveDamage(unit, enemy, charge, true).value;
      enemyHp -= opening + (hits - 1) * normal;
    }
    if (enemyHp <= 0) return unit;

    const taken = first.damageTakenMultiplier ?? 1;
    const regen = first.healingRatePerSecond ?? 0;
    const duration = first.duration ?? 0;
    const damage = incoming.value * taken;
    const net = damage - regen * enemyCycle;
    const hitsToDie = Math.min(net > 0 ? hitsNeeded(remaining, net) : Infinity,
      hitsNeeded(remaining + regen * duration, damage));
    const death = start + hitsToDie * enemyCycle;
    const total = hitsThrough(death);

    // Weight by swings landed in each non-stacking tier, not by elapsed time.
    let bonus = 0;
    for (const [i, tier] of tiers.entries()) {
      if (!tier.damageMultiplier || hits >= total || enemyHp <= 0) break;
      const next = tiers[i + 1];
      const limit = next ? crossing(next.below).hits : total;
      const expiry = tier.duration ? Math.ceil((start + tier.duration - firstSwing) / cycle) : total;
      const boosted = { ...weapon, damage: weapon.damage * tier.damageMultiplier };
      const hit = computeEffectiveDamage(unit, enemy, 0, false, boosted).value;
      const count = Math.max(0, Math.min(total, limit, expiry, hits + hitsNeeded(enemyHp, hit)) - hits);
      hits += count;
      bonus += count * (hit - normal);
      enemyHp -= count * hit;
      // Don't let overkill from the last boosted swing fund an earlier kill.
      if (count && enemyHp < 0) bonus -= Math.min(hit - normal, -enemyHp);
    }
    if (enemyHp > 0) hits += hitsNeeded(enemyHp, normal);
    const swings = Math.max(1, Math.min(hits, total) - skipFirst);
    const end = Math.min(death, firstSwing + (hits - 1) * cycle);
    const resisted = Math.min(remaining / taken - remaining, Math.floor((end - start) / enemyCycle) * incoming.value * (1 - taken));
    const extraHp = resisted + regen * Math.min(duration, end - start);
    if (!bonus && !extraHp) return unit;
    const hitpoints = unit.hitpoints + extraHp;
    return {
      ...unit, maxHitpoints: unit.hitpoints, hitpoints, hpStartFraction: (hp + extraHp) / hitpoints,
      healthBonusPerHit: bonus / swings,
    };
  }

  return [scale(A, B, chargeA, chargeB), scale(B, A, chargeB, chargeA)] as const;
}

export function computeVersus(
  a: AoE4Unit | UnifiedVariation,
  b: AoE4Unit | UnifiedVariation,
  activeAbilitiesA?: string[],
  activeAbilitiesB?: string[],
  chargeBonusA: number = 0,
  chargeBonusB: number = 0,
  allowKiting: boolean = false,
  startDistance: number = START_DISTANCE,
  aNoTimer?: AoE4Unit | UnifiedVariation,
  bNoTimer?: AoE4Unit | UnifiedVariation,
  timedDurationA?: number,
  timedDurationB?: number,
): VersusResult {
  let A = toCombatEntity(a, activeAbilitiesA);
  let B = toCombatEntity(b, activeAbilitiesB);
  const AnoTimer = aNoTimer ? toCombatEntity(aNoTimer, activeAbilitiesA) : undefined;
  const BnoTimer = bNoTimer ? toCombatEntity(bNoTimer, activeAbilitiesB) : undefined;

  // Approach phase: ranged gets free shots while melee closes the gap
  const isMeleeA_approach = getMaxRange(A) < 1;
  const isMeleeB_approach = getMaxRange(B) < 1;
  let approachShotsForRanged = 0;
  let approachDamageForRanged = 0;
  let lethalApproach = false;
  const approachTimelineForRanged: { t: number; weapon: string; dmg: number }[] = [];
  if (isMeleeA_approach !== isMeleeB_approach && startDistance > 0) {
    const meleeEnt = isMeleeA_approach ? A : B;
    const rangedEnt = isMeleeA_approach ? B : A;
    const rangedWeapon = getRangedWeapon(rangedEnt);
    const rangedRange = getMaxRange(rangedEnt);
    const T_free = Math.min(startDistance, rangedRange) / Math.max(0.1, meleeEnt.moveSpeed);
    const asRanged = (rangedWeapon?.speed ?? rangedEnt.weapons[0]?.speed ?? 0) * (1 + (meleeEnt.opponentAttackSpeedDebuff ?? 0));
    const wRanged = rangedWeapon?.durations?.windup ?? 0;
    // Subtract projectile travel time: only shots whose projectile lands ≤ T_free count as
    // approach damage. Mirrors the ARCHER_TRAVEL_TIME subtraction in computeDamageInTime.
    const approachTravelTime = isArcher(rangedEnt) ? ARCHER_TRAVEL_TIME : 0;
    const shotsDeadline = T_free - approachTravelTime;
    const shots = asRanged > 0 && shotsDeadline >= wRanged
      ? Math.floor((shotsDeadline - wRanged) / asRanged) + 1
      : 0;
    // Free shots use the RANGED weapon (bow for hybrids), not weapons[0] (which may be melee).
    const approachDmgPerShot = computeEffectiveDamage(rangedEnt, meleeEnt, 0, false, rangedWeapon).value;
    if (shots > 0 && approachDmgPerShot > 0) {
      const approachDmg = shots * approachDmgPerShot;
      const currentHp = meleeEnt.hitpoints * (meleeEnt.hpStartFraction ?? 1);
      lethalApproach = approachDmg >= currentHp;
      const newFraction = Math.max(1 / meleeEnt.hitpoints, (currentHp - approachDmg) / meleeEnt.hitpoints);
      if (isMeleeA_approach) A = { ...A, hpStartFraction: newFraction };
      else B = { ...B, hpStartFraction: newFraction };
      approachShotsForRanged = shots;
      approachDamageForRanged = approachDmg;
      // Land times of the free shots (windup + i·cadence + projectile travel), capped for display
      const wName = rangedWeapon?.name ?? 'Ranged';
      const nShown = Math.min(shots, 12);
      for (let i = 0; i < nShown; i++) {
        approachTimelineForRanged.push({ t: wRanged + i * asRanged + approachTravelTime, weapon: wName, dmg: approachDmgPerShot });
      }
    }
  }

  if (!lethalApproach) [A, B] = applyHealthBasedAbilities(A, B, chargeBonusA, chargeBonusB);
  let metricsA = computeMetrics(A, B, chargeBonusA, 1, 1, true, AnoTimer, timedDurationA, BnoTimer, timedDurationB);
  let metricsB = computeMetrics(B, A, chargeBonusB, 1, 1, true, BnoTimer, timedDurationB, AnoTimer, timedDurationA);

  // Annotate the ranged unit's metrics with approach shots + damage + timeline for display purposes
  if (approachShotsForRanged > 0) {
    if (isMeleeA_approach) metricsB = { ...metricsB, approachShots: approachShotsForRanged, approachDamage: approachDamageForRanged, approachTimeline: approachTimelineForRanged };
    else metricsA = { ...metricsA, approachShots: approachShotsForRanged, approachDamage: approachDamageForRanged, approachTimeline: approachTimelineForRanged };
  }

  // Apply movement / kiting adjustments (only when enabled)
  if (allowKiting) {
    ({ adjustedA: metricsA, adjustedB: metricsB } = applyKitingToMetrics(metricsA, metricsB, A, B, startDistance, AnoTimer, timedDurationA, BnoTimer, timedDurationB));
  }

  // Determine winner via TTK (lower wins), draw only if TTKs are exactly equal
  let winner: "draw" | "attacker" | "defender" = "draw";
  if (metricsA.cannotAttackUnits && metricsB.cannotAttackUnits) {
    winner = "draw";
  } else if (metricsA.cannotAttackUnits) {
    winner = "defender";
  } else if (metricsB.cannotAttackUnits) {
    winner = "attacker";
  } else if (!metricsA.bugAttackSpeed && !metricsB.bugAttackSpeed) {
    const tA = metricsA.timeToKill;
    const tB = metricsB.timeToKill;
    if (tA !== null && tB === null) {
      winner = "attacker"; // B can never kill A (kiting)
    } else if (tB !== null && tA === null) {
      winner = "defender"; // A can never kill B (kiting)
    } else if (tA !== null && tB !== null) {
      winner = tA === tB ? "draw" : (tA < tB ? "attacker" : "defender");
    }
  }

  let winnerHpRemaining: number | undefined;
  if (winner === "attacker" && metricsA.timeToKill !== null) {
    // Use exact (unrounded) TTK to avoid giving the loser one extra discrete hit due to rounding.
    // Pass B's noTimer + timedDuration so its damage is phase-corrected if it has a timed ability.
    const tA = metricsA.timeToKillExact ?? metricsA.timeToKill;
    const healingA = (metricsA.hitsToKill ?? 0) * (A.healingRate ?? 0)
      + tA * Math.max(0, A.healingRatePerSecond ?? 0);
    const startHpA = A.hitpoints * (A.hpStartFraction ?? 1);
    winnerHpRemaining = Math.min(a.hitpoints, Math.max(0, startHpA - computeDamageInTime(B, A, chargeBonusB, tA, BnoTimer, timedDurationB) + healingA));
  } else if (winner === "defender" && metricsB.timeToKill !== null) {
    const tB = metricsB.timeToKillExact ?? metricsB.timeToKill;
    const healingB = (metricsB.hitsToKill ?? 0) * (B.healingRate ?? 0)
      + tB * Math.max(0, B.healingRatePerSecond ?? 0);
    const startHpB = B.hitpoints * (B.hpStartFraction ?? 1);
    winnerHpRemaining = Math.min(b.hitpoints, Math.max(0, startHpB - computeDamageInTime(A, B, chargeBonusA, tB, AnoTimer, timedDurationA) + healingB));
  }

  return {
    attacker: metricsA,
    defender: metricsB,
    winner,
    winnerHpRemaining,
  };
}

// Compute versus with equal cost multipliers
export const aggregatedDPSModel: MultiUnitModel = {
  resolve(A, B, metricsA, metricsB, { multA, multB, totalCostA, totalCostB }) {
    let unitsRemainingA = 0;
    let unitsRemainingB = 0;
    let hpRemainingA = 0;
    let hpRemainingB = 0;

    if (metricsA.timeToKill !== null && metricsB.timeToKill !== null) {
      const combatDuration = Math.min(metricsA.timeToKill, metricsB.timeToKill);
      const totalHP_A = A.hitpoints * multA;
      const totalHP_B = B.hitpoints * multB;

      hpRemainingA = Math.max(0, totalHP_A - (metricsB.dps ?? 0) * combatDuration);
      unitsRemainingA = Math.floor(hpRemainingA / A.hitpoints);

      hpRemainingB = Math.max(0, totalHP_B - (metricsA.dps ?? 0) * combatDuration);
      unitsRemainingB = Math.floor(hpRemainingB / B.hitpoints);
      if (A.maxHitpoints) hpRemainingA *= A.maxHitpoints / A.hitpoints;
      if (B.maxHitpoints) hpRemainingB *= B.maxHitpoints / B.hitpoints;
    }

    let winner: "draw" | "attacker" | "defender" = "draw";
    let winnerHpRemaining: number | undefined;
    let winnerUnitsRemaining: number | undefined;
    let resourceDifference: number | undefined;

    if (unitsRemainingA > unitsRemainingB) {
      winner = "attacker";
      winnerHpRemaining = hpRemainingA;
      winnerUnitsRemaining = unitsRemainingA;
      resourceDifference = unitsRemainingA * (totalCostA / multA);
    } else if (unitsRemainingB > unitsRemainingA) {
      winner = "defender";
      winnerHpRemaining = hpRemainingB;
      winnerUnitsRemaining = unitsRemainingB;
      resourceDifference = unitsRemainingB * (totalCostB / multB);
    } else if (hpRemainingA > hpRemainingB) {
      winner = "attacker";
      winnerHpRemaining = hpRemainingA;
      winnerUnitsRemaining = 0;
    } else if (hpRemainingB > hpRemainingA) {
      winner = "defender";
      winnerHpRemaining = hpRemainingB;
      winnerUnitsRemaining = 0;
    }

    return { winner, winnerHpRemaining, winnerUnitsRemaining, resourceDifference };
  },
};

export function computeVersusAtEqualCost(
  a: AoE4Unit | UnifiedVariation,
  b: AoE4Unit | UnifiedVariation,
  activeAbilitiesA?: string[],
  activeAbilitiesB?: string[],
  chargeBonusA: number = 0,
  chargeBonusB: number = 0,
  allowKiting: boolean = false,
  startDistance: number = START_DISTANCE,
  model: MultiUnitModel = aggregatedDPSModel,
  customMults?: { multA: number; multB: number },
): VersusResult & { multipliers: { multA: number; multB: number; totalCostA: number; totalCostB: number } } {
  const [A, B] = applyHealthBasedAbilities(toCombatEntity(a, activeAbilitiesA), toCombatEntity(b, activeAbilitiesB), chargeBonusA, chargeBonusB);

  const costA = totalCost(A);
  const costB = totalCost(B);
  const multipliers = customMults
    ? { multA: customMults.multA, multB: customMults.multB, totalCostA: customMults.multA * costA, totalCostB: customMults.multB * costB }
    : calculateEqualCostMultipliers(costA, costB);

  let metricsA = computeMetrics(A, B, chargeBonusA, multipliers.multA, multipliers.multB);
  let metricsB = computeMetrics(B, A, chargeBonusB, multipliers.multB, multipliers.multA);

  if (allowKiting) {
    ({ adjustedA: metricsA, adjustedB: metricsB } = applyKitingToMetrics(metricsA, metricsB, A, B, startDistance));
  }

  // Special case: one side cannot attack units (e.g. ram)
  if (metricsA.cannotAttackUnits || metricsB.cannotAttackUnits) {
    const winner: "draw" | "attacker" | "defender" =
      metricsA.cannotAttackUnits && metricsB.cannotAttackUnits ? "draw" :
        metricsA.cannotAttackUnits ? "defender" : "attacker";
    return { attacker: metricsA, defender: metricsB, winner, multipliers };
  }

  // Kiting: one side can never deal damage → immediate winner
  if (!metricsA.bugAttackSpeed && !metricsB.bugAttackSpeed) {
    if (metricsA.timeToKill !== null && metricsB.timeToKill === null) {
      return { attacker: metricsA, defender: metricsB, winner: "attacker", multipliers };
    } else if (metricsB.timeToKill !== null && metricsA.timeToKill === null) {
      return { attacker: metricsA, defender: metricsB, winner: "defender", multipliers };
    }
  }

  // Approach phase: when one side is ranged and the other is melee, ranged gets free shots
  // while melee closes the gap. T_free_shots = min(startDistance, rangedRange) / melee.moveSpeed.
  // Damage distributed evenly across melee units; result injected as hpStartFraction.
  let resolveA: CombatEntity = A;
  let resolveB: CombatEntity = B;

  const isMeleeA_approach = getMaxRange(A) < 1;
  const isMeleeB_approach = getMaxRange(B) < 1;

  if (isMeleeA_approach !== isMeleeB_approach && startDistance > 0) {
    const meleeEnt = isMeleeA_approach ? A : B;
    const rangedEnt = isMeleeA_approach ? B : A;
    const multMelee = isMeleeA_approach ? multipliers.multA : multipliers.multB;
    const multRanged = isMeleeA_approach ? multipliers.multB : multipliers.multA;

    const rangedWeapon = getRangedWeapon(rangedEnt);
    const rangedRange = getMaxRange(rangedEnt);
    const T_free = Math.min(startDistance, rangedRange) / Math.max(0.1, meleeEnt.moveSpeed ?? 1.5);
    const asRanged = (rangedWeapon?.speed ?? rangedEnt.weapons[0]?.speed ?? 0) * (1 + (meleeEnt.opponentAttackSpeedDebuff ?? 0));
    const wRanged = rangedWeapon?.durations?.windup ?? 0;
    const approachTravelTimeEc = isArcher(rangedEnt) ? ARCHER_TRAVEL_TIME : 0;
    const shotsDeadlineEc = T_free - approachTravelTimeEc;
    const shots = asRanged > 0 && shotsDeadlineEc >= wRanged
      ? Math.floor((shotsDeadlineEc - wRanged) / asRanged) + 1
      : 0;
    // Free shots use the RANGED weapon (bow for hybrids), not weapons[0] (which may be melee).
    const approachDmgPerShot = computeEffectiveDamage(rangedEnt, meleeEnt, 0, false, rangedWeapon).value;

    if (shots > 0) {
      const totalApproachDmg = multRanged * shots * approachDmgPerShot;
      const dmgPerMelee = totalApproachDmg / multMelee;
      const currentHp = meleeEnt.hitpoints * (meleeEnt.hpStartFraction ?? 1);
      const newFraction = Math.max(1 / meleeEnt.hitpoints, (currentHp - dmgPerMelee) / meleeEnt.hitpoints);

      if (isMeleeA_approach) resolveA = { ...A, hpStartFraction: newFraction };
      else resolveB = { ...B, hpStartFraction: newFraction };
    }
  }

  const resolved = model.resolve(resolveA, resolveB, metricsA, metricsB, multipliers);

  return { attacker: metricsA, defender: metricsB, multipliers, ...resolved };
}

// Focus-fire: discrete attack-cycle simulation.
// Both sides fire in synchronized volleys (all units of a side fire together).
// Each side concentrates fire on one target at a time; when it dies the next one is targeted.
// tA / tB advance by attackSpeed each shot — no fractional attacks.
//
// Wrapper. Both Target focus and Attack move share ONE combat engine (the batch engine:
// batchFirstDeathTime + advanceBatchFF), differing only in how units are GROUPED. So when the
// grouping is forced — e.g. 1v2, necessarily one batch of 1-vs-2 — both models give the exact
// same math; they only diverge once grouping has freedom (≥2 per side).
// - melee crowd (>5 a side): physical surround cap (max 5 per target, 8 on a lone last unit)
//   → capped random MC batches (resolveFocusFireCappedMC).
// - otherwise (melee ≤5, or ranged at any count — ranged has no surround cap): a single focus
//   batch (resolveFocusFireSingleBatch), everyone concentrates on one target, deterministic.
// computeLoserUnitsToWin still uses resolveFocusFireDeterministic (stable binary search).
export const focusFireModel: MultiUnitModel = {
  resolve(A, B, metricsA, metricsB, mult) {
    const isMeleeA = getMaxRange(A) < 1;
    const isMeleeB = getMaxRange(B) < 1;
    if (isMeleeA && isMeleeB && (mult.multA > 5 || mult.multB > 5))
      return resolveFocusFireCappedMC(A, B, metricsA, metricsB, mult);
    return resolveFocusFireSingleBatch(A, B, metricsA, metricsB, mult);
  },
};

// Single focus batch: each side concentrates all fire on one target (focus fire), resolved
// deterministically by the shared batch engine — windup at the initial engagement only, overkill
// lost, both sides retarget to the next unit on death (bRetargets=true). Because it is the same
// engine Attack move uses per batch, a forced single grouping (e.g. 1v2) yields an identical
// result. Used for melee ≤5 and ranged at any count (ranged has no surround cap, so all units
// can focus one target). No MC / no variance → no mcDistribution.
function resolveFocusFireSingleBatch(
  A: CombatEntity, B: CombatEntity,
  metricsA: VersusMetrics, metricsB: VersusMetrics,
  mult: { multA: number; multB: number; totalCostA: number; totalCostB: number },
): Pick<VersusResult, 'winner' | 'winnerHpRemaining' | 'winnerUnitsRemaining' | 'resourceDifference' | 'mcDistribution'> {
  return resolveBatchEngine(A, B, metricsA, metricsB, mult, {
    formBatches: formSingleBatch, bRetargets: true, capped: false, iterations: 1,
  });
}

// ─── Time-based mechanics for the hit-based simulators ───────────────────────
// computeMetrics folds poison/bleed, thorns, per-second regen and per-hit healing into dps /
// hitsToKill / TTK. The focus-fire & batch models bypass those outputs and re-simulate from
// effectiveDamagePerHit, so without the helpers below every one of those mechanics reads as 0.
// They do NOT all scale the same way, which is why they are injected at two different levels:
//   - attacker-owned (bleed, thorns) → folded into per-unit per-cycle damage, so the sims'
//     `dmg * attackerCount` scales them correctly (N archers ⇒ N poison stacks).
//   - defender-owned (regen, per-hit healing) → passed separately to the sim loops, which know
//     the unit counts; folding them into `dmg` would scale healing by the attacker count.

// Attacker-owned DPS inflicted on the defender, independent of hit damage.
// Mirrors the bleed + thorns blocks of computeMetrics.
function timeBasedDps(attacker: CombatEntity, defender: CombatEntity): number {
  const bleed = attacker.opponentHealingRateDebuff ?? 0;
  let thorns = 0;
  const coeff = attacker.dpsVsMeleeASCoeff ?? 0;
  if (coeff > 0 && defender.classes.some(c => c.toLowerCase() === 'melee')) {
    const defenderAS = (defender.weapons[0]?.speed ?? 0) * (1 + (attacker.opponentAttackSpeedDebuff ?? 0));
    if (defenderAS > 0) thorns = coeff / defenderAS;
  }
  return bleed + thorns;
}

// A unit's own sustained regen, in HP/s. healingRate is per hit the unit LANDS, so it converts
// to a rate through the unit's own attack cycle — equivalent to computeMetrics' per-hit block in
// the sustained regime. Negative values (e.g. Militia −1 HP/s) stay negative and drain the unit.
function selfRegenPerSec(ent: CombatEntity, ownAttackSpeed: number): number {
  const perSec = ent.healingRatePerSecond ?? 0;
  const perHit = ownAttackSpeed > 0 ? (ent.healingRate ?? 0) / ownAttackSpeed : 0;
  return perSec + perHit;
}

// Net HP one ranged shot removes from the melee unit it is focused on during an approach/kiting
// phase: direct hit + attacker-owned poison/thorns over the cycle, minus the target's own regen.
// Only the focused unit is both taking damage and healing — the rest of the melee side is
// untouched and therefore already at full HP, so its regen is a no-op.
// rangedPerCycle = shots landing per attack cycle (the ranged unit count): poison scales with it,
// regen does NOT, so regen is divided back out before being folded into a per-shot figure.
// May return ≤ 0 when the target out-heals the volley — callers treat that as "can't kill".
function approachDamagePerShot(
  ranged: CombatEntity, melee: CombatEntity,
  hitDmg: number, asRanged: number, rangedPerCycle = 1,
): number {
  const regen = selfRegenPerSec(melee, melee.weapons[0]?.speed ?? 0);
  const net = timeBasedDps(ranged, melee) - regen / Math.max(1, rangedPerCycle);
  return hitDmg - (ranged.healthBonusPerHit ?? 0) + net * asRanged;
}

// Per-cycle damage one unit of each side deals, with attacker-owned time-based DPS folded in.
// Replaces the preamble every focus-fire / batch model used to duplicate.
// null ⇒ the matchup can't be simulated hit-by-hit; caller falls back to aggregatedDPSModel.
function foldedCycleDamage(
  A: CombatEntity, B: CombatEntity, metricsA: VersusMetrics, metricsB: VersusMetrics,
): { dmgA: number; dmgB: number; fDmgA: number; fDmgB: number; asA: number; asB: number; regenA: number; regenB: number } | null {
  const hitA = metricsA.effectiveDamagePerHit;
  const hitB = metricsB.effectiveDamagePerHit;
  const asA = (A.weapons[0]?.speed ?? 0) * (1 + (B.opponentAttackSpeedDebuff ?? 0));
  const asB = (B.weapons[0]?.speed ?? 0) * (1 + (A.opponentAttackSpeedDebuff ?? 0));
  if (!hitA || !hitB || hitA <= 0 || hitB <= 0 || asA <= 0 || asB <= 0) return null;
  // Poison/thorns credited at each shot rather than ticking over its real duration — same
  // approximation computeMetrics already makes, so the models stay mutually consistent.
  const contA = timeBasedDps(A, B) * asA;
  const contB = timeBasedDps(B, A) * asB;
  return {
    dmgA: hitA + contA,
    dmgB: hitB + contB,
    fDmgA: (metricsA.firstHitDamage ?? hitA) + contA,
    fDmgB: (metricsB.firstHitDamage ?? hitB) + contB,
    asA, asB,
    regenA: selfRegenPerSec(A, asA),
    regenB: selfRegenPerSec(B, asB),
  };
}

// Deterministic focus-fire: every unit on a side concentrates on a single shared target.
function resolveFocusFireDeterministic(
  A: CombatEntity, B: CombatEntity,
  metricsA: VersusMetrics, metricsB: VersusMetrics,
  { multA, multB, totalCostA, totalCostB }: { multA: number; multB: number; totalCostA: number; totalCostB: number },
): Pick<VersusResult, 'winner' | 'winnerHpRemaining' | 'winnerUnitsRemaining' | 'resourceDifference'> {
    const folded = foldedCycleDamage(A, B, metricsA, metricsB);
    if (!folded) {
      return aggregatedDPSModel.resolve(A, B, metricsA, metricsB, { multA, multB, totalCostA, totalCostB });
    }
    const { dmgA, dmgB, fDmgA: firstDmgA, fDmgB: firstDmgB, asA, asB, regenA, regenB } = folded;

    // Travel time: ranged projectiles keep flying even if the shooter dies.
    // When A fires alone and kills B, if B's next shot falls within A's travel time window,
    // B's projectile was already committed (in-flight) and still lands.
    const travelTimeA = isArcher(A) ? ARCHER_TRAVEL_TIME : 0;
    const travelTimeB = isArcher(B) ? ARCHER_TRAVEL_TIME : 0;

    // Windup offset: damage lands at cycle_start + windup, not at cycle_start.
    // Two units with different windups can have their attacks land simultaneously even when
    // their cycle starts are staggered (e.g. horseman windup=0.25s, GK windup=0.5s means
    // a horseman cycle starting 0.25s after a GK cycle still lands at the same time).
    // Priority is determined by when damage actually lands, not when the cycle starts.
    const windupA = A.weapons[0]?.durations?.windup ?? 0;
    const windupB = B.weapons[0]?.durations?.windup ?? 0;

    const startHpA = A.hitpoints * (A.hpStartFraction ?? 1);
    const startHpB = B.hitpoints * (B.hpStartFraction ?? 1);

    let deadA = 0, deadB = 0;
    let remA = multA, remB = multB;
    let hpTargetA = startHpA; // HP of the A unit currently focused by B
    let hpTargetB = startHpB; // HP of the B unit currently focused by A

    // kA / kB = shot index; tA = kA * asA is the time of the next A volley
    let kA = 0, kB = 0;
    let tA = 0, tB = 0;

    // Track when each side's last unit was killed (for tiebreak when both reach 0)
    let tKillOfLastB = Infinity; // time A killed B's last unit
    let tKillOfLastA = Infinity; // time B killed A's last unit
    // HP of the winner's current target (pre-travel-shot) at the decisive kill moment
    let hpWinnerAtKillOfLastB = 0;
    let hpWinnerAtKillOfLastA = 0;
    let remAAtKillOfLastB = 0; // remA (pre-decrement) when B's last unit died
    let remBAtKillOfLastA = 0; // remB (pre-decrement snapshot) when A's last unit died

    // Upper bound: at most (multA + multB) kills, each requiring at most ~200 shots
    const MAX_ITER = (multA + multB) * 200 + 500;
    // Time of the previous volley — regen accrues on the focused targets between events.
    let tPrev = 0;
    for (let iter = 0; iter < MAX_ITER; iter++) {
      if (remA <= 0 || remB <= 0) break;

      const tA_adj = tA + windupA;
      const tB_adj = tB + windupB;
      const fireA = tA_adj <= tB_adj;
      const fireB = tB_adj <= tA_adj;

      // Self-regen since the previous volley, on the two currently-focused units (the rest of
      // each side is untouched and therefore already at full HP). Applied before the volley lands.
      const tNow = Math.min(tA_adj, tB_adj);
      const dt = Math.max(0, tNow - tPrev);
      tPrev = tNow;
      if (regenA !== 0 && dt > 0) hpTargetA = Math.min(A.hitpoints, hpTargetA + regenA * dt);
      if (regenB !== 0 && dt > 0) hpTargetB = Math.min(B.hitpoints, hpTargetB + regenB * dt);

      // Both fire simultaneously when damage lands at the same time; applied before resolving deaths
      if (fireA) hpTargetB -= remA * (kA === 0 ? firstDmgA : dmgA);
      if (fireB) hpTargetA -= remB * (kB === 0 ? firstDmgB : dmgB);

      // Snapshot HP after direct hits, before any in-flight projectile modifies them.
      // Used to recover the winner's HP at the decisive kill moment.
      const hpA_pre = hpTargetA;
      const hpB_pre = hpTargetB;

      // Last projectile in flight: when A fires alone and kills B's target, B's projectile
      // was already committed if B's next shot falls within A's travel time window.
      if (fireA && !fireB && hpTargetB <= 0 && remB > 0 && travelTimeA > 0 && (tB - tA) <= travelTimeA) {
        hpTargetA -= remB * dmgB;
      }
      if (fireB && !fireA && hpTargetA <= 0 && remA > 0 && travelTimeB > 0 && (tA - tB) <= travelTimeB) {
        hpTargetB -= remA * dmgA;
      }

      if (fireA) { kA++; tA = kA * asA; }
      if (fireB) { kB++; tB = kB * asB; }

      // Snapshot rem before deaths are resolved so both blocks see the pre-decrement values.
      const remA_snap = remA;
      const remB_snap = remB;

      // Resolve deaths (simultaneous kills handled correctly — both decrement)
      if (hpTargetB <= 0) {
        deadB++;
        remB = multB - deadB;
        hpTargetB = remB > 0 ? startHpB : 0;
        if (remB === 0) {
          tKillOfLastB = tA_adj;
          hpWinnerAtKillOfLastB = hpA_pre;
          remAAtKillOfLastB = remA_snap;
        }
      }
      if (hpTargetA <= 0) {
        deadA++;
        remA = multA - deadA;
        hpTargetA = remA > 0 ? startHpA : 0;
        if (remA === 0) {
          tKillOfLastA = tB_adj;
          hpWinnerAtKillOfLastA = hpB_pre;
          remBAtKillOfLastA = remB_snap;
        }
      }
    }

    const totalHpA = remA > 0 ? (remA - 1) * startHpA + Math.max(0, hpTargetA) : 0;
    const totalHpB = remB > 0 ? (remB - 1) * startHpB + Math.max(0, hpTargetB) : 0;

    let winner: "draw" | "attacker" | "defender" = "draw";
    let winnerHpRemaining: number | undefined;
    let winnerUnitsRemaining: number | undefined;
    let resourceDifference: number | undefined;

    if (remA > remB) {
      winner = "attacker";
      winnerHpRemaining = totalHpA;
      winnerUnitsRemaining = remA;
      resourceDifference = remA * (totalCostA / multA);
    } else if (remB > remA) {
      winner = "defender";
      winnerHpRemaining = totalHpB;
      winnerUnitsRemaining = remB;
      resourceDifference = remB * (totalCostB / multB);
    } else if (remA === 0 && remB === 0) {
      // Both sides died: winner is whoever killed the opponent's last unit first.
      // HP remaining = winner's HP at the decisive kill moment (before in-flight shot landed).
      if (tKillOfLastB < tKillOfLastA) {
        winner = "attacker";
        winnerHpRemaining = (remAAtKillOfLastB - 1) * startHpA + Math.max(0, hpWinnerAtKillOfLastB);
        winnerUnitsRemaining = remAAtKillOfLastB;
        resourceDifference = remAAtKillOfLastB * (totalCostA / multA);
      } else if (tKillOfLastA < tKillOfLastB) {
        winner = "defender";
        winnerHpRemaining = (remBAtKillOfLastA - 1) * startHpB + Math.max(0, hpWinnerAtKillOfLastA);
        winnerUnitsRemaining = remBAtKillOfLastA;
        resourceDifference = remBAtKillOfLastA * (totalCostB / multB);
      }
      // else: genuinely simultaneous (tA_adj === tB_adj) → draw
    } else if (totalHpA > totalHpB) {
      // MAX_ITER edge case: same units remaining (>0), HP tiebreak
      winner = "attacker";
      winnerHpRemaining = totalHpA;
      winnerUnitsRemaining = 0;
    } else if (totalHpB > totalHpA) {
      winner = "defender";
      winnerHpRemaining = totalHpB;
      winnerUnitsRemaining = 0;
    }

    return { winner, winnerHpRemaining, winnerUnitsRemaining, resourceDifference };
}

// ─── Capped melee focus-fire (Monte-Carlo) ───────────────────────────────────
// Physical surround limit: at most CAP_SURROUND melee units can attack one target at once;
// CAP_LAST_UNIT when the target is the lone last unit of its side (it can be swarmed from
// more angles). A melee side with >5 units therefore can't all focus one target — units
// fight in random batches and the overflow waits idle, cycling in as front-liners die.
const CAP_SURROUND = 5;
const CAP_LAST_UNIT = 8;

// Max units one side may field in a batch, given how many enemies that batch holds.
function batchCap(opposingCount: number): number {
  return opposingCount <= 1 ? CAP_LAST_UNIT : CAP_SURROUND;
}

// Random capped batch formation: like createBatchesGrouped but each batch holds at most
// batchCap(opposing) units per side. Overflow is pushed to pendingA/pendingB (idle until a
// slot frees). Uneven sizes (randomPartition) — models clustered melee engagements.
function createBatchesGroupedCapped(
  hpA: number[], hpB: number[], pendingA: number[], pendingB: number[],
): Array<{ hpA: number[]; hpB: number[] }> {
  const nA = hpA.length, nB = hpB.length;
  if (nA === 0 || nB === 0) {
    pendingA.push(...hpA);
    pendingB.push(...hpB);
    return [];
  }
  const nBatches = Math.floor(rng() * Math.min(nA, nB)) + 1;
  const sA = [...hpA].sort(() => rng() - 0.5);
  const sB = [...hpB].sort(() => rng() - 0.5);
  const sizesA = randomPartition(nA, nBatches);
  const sizesB = randomPartition(nB, nBatches);
  let offA = 0, offB = 0;
  const batches: Array<{ hpA: number[]; hpB: number[] }> = [];
  for (let b = 0; b < nBatches; b++) {
    const wantA = sizesA[b], wantB = sizesB[b];
    const takeA = Math.min(wantA, batchCap(wantB));
    const takeB = Math.min(wantB, batchCap(wantA));
    batches.push({ hpA: sA.slice(offA, offA + takeA), hpB: sB.slice(offB, offB + takeB) });
    pendingA.push(...sA.slice(offA + takeA, offA + wantA));
    pendingB.push(...sB.slice(offB + takeB, offB + wantB));
    offA += wantA; offB += wantB;
  }
  return batches;
}

// ─── Shared batch combat engine ──────────────────────────────────────────────
// ONE event-driven batch resolver used by both "Target focus" and "Attack move". The models
// differ ONLY in config (how units are grouped + bRetargets + iterations), so a forced grouping
// (e.g. 1v2 = necessarily one 1-vs-2 batch) yields the identical result; they diverge only once
// grouping has freedom. Engine internals: batches advance in parallel by T = first death; when a
// batch finishes, survivors (plus idlers) re-join an ongoing batch — randomly (uncapped) or into
// a slot under the surround cap (capped) — else wait pending. Windup is applied at the initial
// engagement only (firstShotUsed). iterations=1 → deterministic single result (no mcDistribution);
// iterations>1 → Monte-Carlo, returns the modal-outcome median + mcDistribution.

type BatchFormer = (hpA: number[], hpB: number[], pendingA: number[], pendingB: number[]) => Array<{ hpA: number[]; hpB: number[] }>;
interface BatchEngineConfig { formBatches: BatchFormer; bRetargets: boolean; capped: boolean; iterations: number; }

// One batch with every unit on each side (pure focus). No randomness.
const formSingleBatch: BatchFormer = (hpA, hpB) => (hpA.length && hpB.length) ? [{ hpA: [...hpA], hpB: [...hpB] }] : [];
// Random uncapped grouping (Attack move) — pending args unused (no overflow without a cap).
const formRandomBatches: BatchFormer = (hpA, hpB) => createBatchesGrouped(hpA, hpB);

function resolveBatchEngine(
  A: CombatEntity, B: CombatEntity,
  metricsA: VersusMetrics, metricsB: VersusMetrics,
  { multA, multB, totalCostA, totalCostB }: { multA: number; multB: number; totalCostA: number; totalCostB: number },
  { formBatches, bRetargets, capped, iterations }: BatchEngineConfig,
): Pick<VersusResult, 'winner' | 'winnerHpRemaining' | 'winnerUnitsRemaining' | 'resourceDifference' | 'mcDistribution'> {
  const folded = foldedCycleDamage(A, B, metricsA, metricsB);
  if (!folded)
    return aggregatedDPSModel.resolve(A, B, metricsA, metricsB, { multA, multB, totalCostA, totalCostB });
  const { dmgA, dmgB, fDmgA, fDmgB, asA, asB, regenA, regenB } = folded;

  const startHpA = A.hitpoints * (A.hpStartFraction ?? 1);
  const startHpB = B.hitpoints * (B.hpStartFraction ?? 1);
  const wA = A.weapons[0]?.durations?.windup ?? 0;
  const wB = B.weapons[0]?.durations?.windup ?? 0;

  type ActiveBatch = { hpA: number[]; hpB: number[]; firstShotUsed: boolean };
  type IterResult = ReturnType<typeof buildBatchResult>;
  const results: IterResult[] = [];
  const durations: number[] = [];
  const MAX_STEPS = (multA + multB) * 2 + 10;
  seedRng(MC_SEED);

  // Re-join a survivor into an ongoing batch (random; cap-respecting when capped), else queue it.
  const place = (hp: number, side: 'A' | 'B', batches: ActiveBatch[], pending: number[]) => {
    const pool = capped
      ? batches.filter(b => side === 'A' ? b.hpA.length < batchCap(b.hpB.length) : b.hpB.length < batchCap(b.hpA.length))
      : batches;
    if (pool.length === 0) { pending.push(hp); return; }
    const t = pool[Math.floor(rng() * pool.length)];
    if (side === 'A') t.hpA.push(hp); else t.hpB.push(hp);
  };

  for (let iter = 0; iter < iterations; iter++) {
    let timeElapsed = 0;
    const pendingA: number[] = [];
    const pendingB: number[] = [];
    const init = formBatches(Array(multA).fill(startHpA), Array(multB).fill(startHpB), pendingA, pendingB);
    const active: ActiveBatch[] = init.map(b => ({ hpA: b.hpA.slice(), hpB: b.hpB.slice(), firstShotUsed: false }));

    for (let step = 0; step < MAX_STEPS && active.length > 0; step++) {
      const T = Math.min(...active.map(b => {
        const cFA = b.firstShotUsed ? dmgA : fDmgA;
        const cFB = b.firstShotUsed ? dmgB : fDmgB;
        return batchFirstDeathTime(b.hpA, b.hpB, dmgA, dmgB, cFA, cFB, asA, asB, b.firstShotUsed ? 0 : wA, b.firstShotUsed ? 0 : wB, regenA, regenB);
      }));
      if (!isFinite(T)) break;
      timeElapsed += T;

      const nextActive: ActiveBatch[] = [];
      for (const b of active) {
        const cFA = b.firstShotUsed ? dmgA : fDmgA;
        const cFB = b.firstShotUsed ? dmgB : fDmgB;
        const r = advanceBatchFF(b.hpA, b.hpB, T, dmgA, dmgB, cFA, cFB, asA, asB, b.firstShotUsed ? 0 : wA, b.firstShotUsed ? 0 : wB, bRetargets, regenA, regenB, A.hitpoints, B.hitpoints);
        const nA = r.hpA.filter(h => h > 0);
        const nB = r.hpB.filter(h => h > 0);
        if (nA.length > 0 && nB.length > 0) {
          nextActive.push({ hpA: nA, hpB: nB, firstShotUsed: true });
        } else {
          for (const hp of nA) place(hp, 'A', nextActive, pendingA);
          for (const hp of nB) place(hp, 'B', nextActive, pendingB);
        }
      }

      // All batches finished simultaneously: start fresh batches from the pending survivors.
      if (nextActive.length === 0 && pendingA.length > 0 && pendingB.length > 0) {
        const snapA = pendingA.splice(0);
        const snapB = pendingB.splice(0);
        const fresh = formBatches(snapA, snapB, pendingA, pendingB);
        for (const b of fresh) nextActive.push({ hpA: b.hpA.slice(), hpB: b.hpB.slice(), firstShotUsed: false });
      }

      // Flush any remaining pending into the active batches.
      for (const hp of pendingA.splice(0)) place(hp, 'A', nextActive, pendingA);
      for (const hp of pendingB.splice(0)) place(hp, 'B', nextActive, pendingB);

      active.length = 0;
      active.push(...nextActive);
    }

    const finalA = [...pendingA, ...active.flatMap(b => b.hpA)].filter(h => h > 0);
    const finalB = [...pendingB, ...active.flatMap(b => b.hpB)].filter(h => h > 0);
    results.push(buildBatchResult(
      finalA.length, finalB.length,
      survivingHp(A, finalA), survivingHp(B, finalB),
      multA, multB, totalCostA, totalCostB,
    ));
    if (timeElapsed > 0) durations.push(timeElapsed);
  }

  // Deterministic single run → plain result, no win-rate band.
  if (iterations === 1) return results[0];

  const nWinA = results.filter(r => r.winner === 'attacker').length;
  const nWinB = results.filter(r => r.winner === 'defender').length;
  const nDraw = results.filter(r => r.winner === 'draw').length;
  const n = results.length;
  const mcDistribution: MCDistribution = {
    winRateA: nWinA / n,
    winRateB: nWinB / n,
    drawRate: nDraw / n,
    iterations: n,
    durationMin: durations.length ? Math.min(...durations) : undefined,
    durationMax: durations.length ? Math.max(...durations) : undefined,
    whenAWins: computeMCWinnerStats(results, 'attacker'),
    whenBWins: computeMCWinnerStats(results, 'defender'),
  };

  const modeWinner = nWinA >= nWinB && nWinA >= nDraw ? 'attacker'
    : nWinB > nWinA && nWinB >= nDraw ? 'defender' : 'draw';
  const modeResults = results.filter(r => r.winner === modeWinner);
  modeResults.sort((a, b) =>
    (b.winnerUnitsRemaining ?? 0) - (a.winnerUnitsRemaining ?? 0) ||
    (b.winnerHpRemaining ?? 0) - (a.winnerHpRemaining ?? 0)
  );
  const median = modeResults[Math.floor(modeResults.length / 2)];
  return { ...median, mcDistribution };
}

// Melee-crowd focus fire (Target focus, melee >5): capped random batches with idle overflow.
function resolveFocusFireCappedMC(
  A: CombatEntity, B: CombatEntity,
  metricsA: VersusMetrics, metricsB: VersusMetrics,
  mult: { multA: number; multB: number; totalCostA: number; totalCostB: number },
): Pick<VersusResult, 'winner' | 'winnerHpRemaining' | 'winnerUnitsRemaining' | 'resourceDifference' | 'mcDistribution'> {
  return resolveBatchEngine(A, B, metricsA, metricsB, mult, {
    formBatches: createBatchesGroupedCapped, bRetargets: true, capped: true, iterations: MC_ITERATIONS,
  });
}

// ─── Focus-Fire Batches helpers ──────────────────────────────────────────────

const MC_ITERATIONS = 200;

function createBatchesFF(hpA: number[], hpB: number[]): Array<{ hpA: number[]; hpB: number[] }> {
  const nA = hpA.length, nB = hpB.length;
  const batches: Array<{ hpA: number[]; hpB: number[] }> = [];
  if (nA >= nB) {
    const base = Math.floor(nA / nB), extra = nA % nB;
    let ai = 0;
    for (let i = 0; i < nB; i++) {
      const c = i < extra ? base + 1 : base;
      batches.push({ hpA: hpA.slice(ai, ai + c), hpB: [hpB[i]] });
      ai += c;
    }
  } else {
    const base = Math.floor(nB / nA), extra = nB % nA;
    let bi = 0;
    for (let i = 0; i < nA; i++) {
      const c = i < extra ? base + 1 : base;
      batches.push({ hpA: [hpA[i]], hpB: hpB.slice(bi, bi + c) });
      bi += c;
    }
  }
  return batches;
}

// Uniform random composition of N into k positive-integer parts.
function randomPartition(N: number, k: number): number[] {
  if (k === 1) return [N];
  // Pick k-1 distinct cut points from {1..N-1} via partial Fisher-Yates
  const gaps = Array.from({ length: N - 1 }, (_, i) => i + 1);
  for (let i = 0; i < k - 1; i++) {
    const j = i + Math.floor(rng() * (gaps.length - i));
    [gaps[i], gaps[j]] = [gaps[j], gaps[i]];
  }
  const cuts = gaps.slice(0, k - 1).sort((a, b) => a - b);
  cuts.push(N);
  let prev = 0;
  return cuts.map(c => { const s = c - prev; prev = c; return s; });
}

// Random batch formation: nBatches drawn uniformly from [1, min(nA,nB)];
// both sides independently partitioned into nBatches non-empty groups.
function createBatchesGrouped(hpA: number[], hpB: number[]): Array<{ hpA: number[]; hpB: number[] }> {
  const nA = hpA.length, nB = hpB.length;
  const nBatches = Math.floor(rng() * Math.min(nA, nB)) + 1;
  const sA = [...hpA].sort(() => rng() - 0.5);
  const sB = [...hpB].sort(() => rng() - 0.5);
  const sizesA = randomPartition(nA, nBatches);
  const sizesB = randomPartition(nB, nBatches);
  let offA = 0, offB = 0;
  return Array.from({ length: nBatches }, (_, b) => {
    const batch = { hpA: sA.slice(offA, offA + sizesA[b]), hpB: sB.slice(offB, offB + sizesB[b]) };
    offA += sizesA[b]; offB += sizesB[b];
    return batch;
  });
}

// Returns time of first death in this batch (either side).
// A side fires as a volley of aC units; B side as a volley of bC units.
// regenA/regenB = HP/s each unit of that side heals on its own. Net progress per attack cycle can
// go ≤ 0 once a target out-heals the incoming volley, in which case it never dies → Infinity
// (callers treat a non-finite T as "batch can't resolve" and stop).
function batchFirstDeathTime(
  hpA: number[], hpB: number[],
  dmgA: number, dmgB: number,
  fDmgA: number, fDmgB: number,
  asA: number, asB: number,
  wA: number, wB: number,
  regenA = 0, regenB = 0,
): number {
  const aC = hpA.length, bC = hpB.length;
  const remB = hpB[0] - aC * fDmgA;
  const netB = aC * dmgA - regenB * asA; // HP actually removed from the focused B unit per A cycle
  const T_B = remB <= 0 ? wA : (netB <= 0 ? Infinity : wA + Math.ceil(remB / netB) * asA);
  const remA = hpA[0] - bC * fDmgB;
  const netA = bC * dmgB - regenA * asB;
  const T_A = remA <= 0 ? wB : (netA <= 0 ? Infinity : wB + Math.ceil(remA / netA) * asB);
  return Math.min(T_A, T_B);
}

// Advances a batch to time T: returns HP after T seconds of combat.
// Units that die (HP <= 0) are included — caller filters them out.
// regenA/regenB (HP/s per unit) are applied to every surviving unit over T, capped at maxHpA/maxHpB
// — per-unit, never scaled by the opposing count. Applied after the volleys: a unit brought to 0 by
// this step stays dead rather than being regenerated back above 0.
function advanceBatchFF(
  hpA: number[], hpB: number[],
  T: number,
  dmgA: number, dmgB: number,
  fDmgA: number, fDmgB: number,
  asA: number, asB: number,
  wA: number, wB: number,
  bRetargets = false,
  regenA = 0, regenB = 0,
  maxHpA = Infinity, maxHpB = Infinity,
): { hpA: number[]; hpB: number[] } {
  const aC = hpA.length, bC = hpB.length;
  const sA = T >= wA ? Math.floor((T - wA) / asA) + 1 : 0;
  const sB = T >= wB ? Math.floor((T - wB) / asB) + 1 : 0;
  const newHpA = [...hpA];
  const newHpB = [...hpB];
  // A-side focus fire: each volley hits one B target; on death the next volley moves to the
  // next unit (overkill lost, never carried).
  let bTarget = 0;
  for (let shot = 0; shot < sA && bTarget < newHpB.length; shot++) {
    newHpB[bTarget] -= (shot === 0 ? fDmgA : dmgA) * aC;
    if (newHpB[bTarget] <= 0) bTarget++;
  }
  // B-side: default (Attack move) dumps all fire on A[0]. With bRetargets (Target focus) it
  // focus-fires symmetrically — moves to the next A unit on death, overkill lost.
  if (bRetargets) {
    let aTarget = 0;
    for (let shot = 0; shot < sB && aTarget < newHpA.length; shot++) {
      newHpA[aTarget] -= (shot === 0 ? fDmgB : dmgB) * bC;
      if (newHpA[aTarget] <= 0) aTarget++;
    }
  } else {
    const dToA = sB > 0 ? bC * (fDmgB + Math.max(0, sB - 1) * dmgB) : 0;
    newHpA[0] -= dToA;
  }
  // Self-regen over the step, per surviving unit (survivors only — no resurrecting a corpse).
  if (regenA !== 0) {
    for (let i = 0; i < newHpA.length; i++) {
      if (newHpA[i] > 0) newHpA[i] = Math.min(maxHpA, newHpA[i] + regenA * T);
    }
  }
  if (regenB !== 0) {
    for (let i = 0; i < newHpB.length; i++) {
      if (newHpB[i] > 0) newHpB[i] = Math.min(maxHpB, newHpB[i] + regenB * T);
    }
  }
  return { hpA: newHpA, hpB: newHpB };
}

function survivingHp(unit: CombatEntity, hp: number[]) {
  return hp.reduce((sum, h) => sum + Math.max(0, Math.min(h, unit.maxHitpoints ?? Infinity)), 0);
}

function buildBatchResult(
  remA: number, remB: number,
  totalHpA: number, totalHpB: number,
  multA: number, multB: number,
  totalCostA: number, totalCostB: number,
): Pick<VersusResult, 'winner' | 'winnerHpRemaining' | 'winnerUnitsRemaining' | 'resourceDifference'> {
  let winner: "draw" | "attacker" | "defender" = "draw";
  let winnerHpRemaining: number | undefined;
  let winnerUnitsRemaining: number | undefined;
  let resourceDifference: number | undefined;
  if (remA > remB) {
    winner = "attacker"; winnerHpRemaining = totalHpA; winnerUnitsRemaining = remA;
    resourceDifference = remA * (totalCostA / multA);
  } else if (remB > remA) {
    winner = "defender"; winnerHpRemaining = totalHpB; winnerUnitsRemaining = remB;
    resourceDifference = remB * (totalCostB / multB);
  } else if (totalHpA > totalHpB) {
    winner = "attacker"; winnerHpRemaining = totalHpA; winnerUnitsRemaining = 0;
  } else if (totalHpB > totalHpA) {
    winner = "defender"; winnerHpRemaining = totalHpB; winnerUnitsRemaining = 0;
  }
  return { winner, winnerHpRemaining, winnerUnitsRemaining, resourceDifference };
}

// Asymmetric simulation: ranged side (conc) concentrates all fire on one melee target at a
// time; melee side (dist) distributes — each unit independently attacks a different ranged
// target (round-robin initial assignment, retargets to next alive on death).
// Thin wrapper: identical to simulateAsymmetricFFMixed with uniform full-HP arrays.
function simulateAsymmetricFF(
  nConc: number, startHpConc: number,
  dmgConc: number, fDmgConc: number, asConc: number, wConc: number,
  nDist: number, startHpDist: number,
  dmgDist: number, fDmgDist: number, asDist: number, wDist: number,
  regenConc = 0, maxHpConc = Infinity,
  regenDist = 0, maxHpDist = Infinity,
): { hpConc: number[]; hpDist: number[] } {
  return simulateAsymmetricFFMixed(
    Array(nConc).fill(startHpConc), dmgConc, fDmgConc, asConc, wConc,
    Array(nDist).fill(startHpDist), dmgDist, fDmgDist, asDist, wDist,
    regenConc, maxHpConc, regenDist, maxHpDist,
  );
}


function computeMCWinnerStats(
  results: Array<Pick<VersusResult, 'winner' | 'winnerHpRemaining' | 'winnerUnitsRemaining' | 'resourceDifference'>>,
  side: 'attacker' | 'defender',
): MCOutcomeStats | undefined {
  const sub = results.filter(r => r.winner === side);
  if (!sub.length) return undefined;
  const asc = (arr: number[]) => [...arr].sort((a, b) => a - b);
  const med = (arr: number[]) => arr[Math.floor(arr.length / 2)];
  const std = (arr: number[]) => {
    const mean = arr.reduce((s, v) => s + v, 0) / arr.length;
    return Math.sqrt(arr.reduce((s, v) => s + (v - mean) ** 2, 0) / arr.length);
  };
  const uArr = asc(sub.map(r => r.winnerUnitsRemaining ?? 0));
  const hArr = asc(sub.map(r => r.winnerHpRemaining ?? 0));
  const rArr = asc(sub.map(r => r.resourceDifference ?? 0));
  return {
    unitsMedian: med(uArr), unitsStd: std(uArr),
    hpMedian: med(hArr), hpStd: std(hArr),
    resourceMedian: med(rArr), resourceStd: std(rArr),
  };
}

// Batches Monte Carlo: runs MC_ITERATIONS simulations with random batch assignment.
// Both-melee / Both-ranged: each majority unit is independently assigned to a random batch
// (multinomial), so batch sizes vary across iterations — models the real variance in unit clustering.
// Asymmetric (ranged vs melee): deterministic symmetric batch model — both sides fight via batches
// (no focus-fire distinction; ranged units are distributed across batches like melee).
// Returns the median representative result + mcDistribution with win rates.
export const focusFireBatchesMCModel: MultiUnitModel = {
  resolve(A, B, metricsA, metricsB, { multA, multB, totalCostA, totalCostB }) {
    const folded = foldedCycleDamage(A, B, metricsA, metricsB);
    if (!folded)
      return aggregatedDPSModel.resolve(A, B, metricsA, metricsB, { multA, multB, totalCostA, totalCostB });
    const { dmgA, dmgB, fDmgA, fDmgB, asA, asB, regenA, regenB } = folded;

    const isMeleeA = getMaxRange(A) < 1;
    const isMeleeB = getMaxRange(B) < 1;

    const startHpA = A.hitpoints * (A.hpStartFraction ?? 1);
    const startHpB = B.hitpoints * (B.hpStartFraction ?? 1);
    const wA = A.weapons[0]?.durations?.windup ?? 0;
    const wB = B.weapons[0]?.durations?.windup ?? 0;

    // Asymmetric (one ranged, one melee): deterministic symmetric batch model — both sides
    // fight via batches, no focus-fire distinction between ranged and melee.
    if (isMeleeA !== isMeleeB) {
      let hpA: number[] = Array(multA).fill(startHpA);
      let hpB: number[] = Array(multB).fill(startHpB);
      const MAX_PHASES = (multA + multB) * 3 + 50;
      for (let phase = 0; phase < MAX_PHASES; phase++) {
        if (!hpA.length || !hpB.length) break;
        const cFA = phase === 0 ? fDmgA : dmgA;
        const cFB = phase === 0 ? fDmgB : dmgB;
        const batches = createBatchesFF(hpA, hpB);
        const T = Math.min(...batches.map(b =>
          batchFirstDeathTime(b.hpA, b.hpB, dmgA, dmgB, cFA, cFB, asA, asB, phase === 0 ? wA : 0, phase === 0 ? wB : 0, regenA, regenB)
        ));
        if (!isFinite(T)) break;
        const nHA: number[] = [], nHB: number[] = [];
        for (const b of batches) {
          const r = advanceBatchFF(b.hpA, b.hpB, T, dmgA, dmgB, cFA, cFB, asA, asB, phase === 0 ? wA : 0, phase === 0 ? wB : 0, false, regenA, regenB, A.hitpoints, B.hitpoints);
          nHA.push(...r.hpA); nHB.push(...r.hpB);
        }
        hpA = nHA.filter(h => h > 0);
        hpB = nHB.filter(h => h > 0);
      }
      const det = buildBatchResult(
        hpA.length, hpB.length,
        survivingHp(A, hpA), survivingHp(B, hpB),
        multA, multB, totalCostA, totalCostB,
      );
      const single = [det];
      return {
        ...det, mcDistribution: {
          winRateA: det.winner === 'attacker' ? 1 : 0,
          winRateB: det.winner === 'defender' ? 1 : 0,
          drawRate: det.winner === 'draw' ? 1 : 0,
          iterations: 1,
          whenAWins: computeMCWinnerStats(single, 'attacker'),
          whenBWins: computeMCWinnerStats(single, 'defender'),
        }
      };
    }

    // Symmetric (both melee / both ranged): random uncapped grouping via the shared engine.
    return resolveBatchEngine(A, B, metricsA, metricsB, { multA, multB, totalCostA, totalCostB }, {
      formBatches: formRandomBatches, bRetargets: false, capped: false, iterations: MC_ITERATIONS,
    });
  },
};

// Batches MC Asymétrique: MC model dedicated to ranged vs melee.
// Melee: floor/ceil across min(5, nMelee) batches (naturally 1–3 per ranged when nMelee ≤ 15).
// Ranged: biased multinomial — each unit independently assigned to a random batch,
//   expected = nRanged / min(5, nMelee) per batch. Batches with 0 ranged: melee idle (survive).
// Symmetric cases fall back to focusFireBatchesMCModel.
export const focusFireBatchesMCAsymmetricModel: MultiUnitModel = {
  resolve(A, B, metricsA, metricsB, { multA, multB, totalCostA, totalCostB }) {
    const folded = foldedCycleDamage(A, B, metricsA, metricsB);
    if (!folded)
      return aggregatedDPSModel.resolve(A, B, metricsA, metricsB, { multA, multB, totalCostA, totalCostB });
    const { dmgA, dmgB, fDmgA, fDmgB, asA, asB, regenA, regenB } = folded;

    const isMeleeA = getMaxRange(A) < 1;
    const isMeleeB = getMaxRange(B) < 1;

    if (isMeleeA === isMeleeB)
      return focusFireBatchesMCModel.resolve(A, B, metricsA, metricsB, { multA, multB, totalCostA, totalCostB });

    // Forced grouping (one side ≤1 unit ⇒ necessarily a single batch): no concentration vs
    // distribution choice, so resolve via the shared single-batch engine — identical to
    // "Target focus" at e.g. 1v2 (1 ranged vs 2 melee).
    if (Math.min(multA, multB) <= 1)
      return resolveFocusFireSingleBatch(A, B, metricsA, metricsB, { multA, multB, totalCostA, totalCostB });

    const startHpA = A.hitpoints * (A.hpStartFraction ?? 1);
    const startHpB = B.hitpoints * (B.hpStartFraction ?? 1);
    const wA = A.weapons[0]?.durations?.windup ?? 0;
    const wB = B.weapons[0]?.durations?.windup ?? 0;

    const nMelee = isMeleeA ? multA : multB;
    const nRanged = isMeleeA ? multB : multA;

    type ActiveBatch = { hpA: number[]; hpB: number[]; firstShotUsed: boolean };
    type IterResult = ReturnType<typeof buildBatchResult>;
    const results: IterResult[] = [];
    const durations: number[] = [];
    const MAX_STEPS = (multA + multB) * 2 + 10;
    seedRng(MC_SEED);

    for (let iter = 0; iter < MC_ITERATIONS; iter++) {
      let timeElapsed = 0;

      const hpMeleeAll = Array(nMelee).fill(isMeleeA ? startHpA : startHpB);
      const hpRangedAll = Array(nRanged).fill(isMeleeA ? startHpB : startHpA);
      const groups = createBatchesGrouped(hpMeleeAll, hpRangedAll);
      const active: ActiveBatch[] = groups.map(g => ({
        hpA: isMeleeA ? g.hpA.slice() : g.hpB.slice(),
        hpB: isMeleeA ? g.hpB.slice() : g.hpA.slice(),
        firstShotUsed: false,
      }));

      const pendingA: number[] = [];
      const pendingB: number[] = [];

      for (let step = 0; step < MAX_STEPS && active.length > 0; step++) {
        const T = Math.min(...active.map(b => {
          const cFA = b.firstShotUsed ? dmgA : fDmgA;
          const cFB = b.firstShotUsed ? dmgB : fDmgB;
          return batchFirstDeathTime(b.hpA, b.hpB, dmgA, dmgB, cFA, cFB, asA, asB, b.firstShotUsed ? 0 : wA, b.firstShotUsed ? 0 : wB, regenA, regenB);
        }));
        if (!isFinite(T)) break;
        timeElapsed += T;

        const nextActive: ActiveBatch[] = [];
        for (const b of active) {
          const cFA = b.firstShotUsed ? dmgA : fDmgA;
          const cFB = b.firstShotUsed ? dmgB : fDmgB;
          const r = advanceBatchFF(b.hpA, b.hpB, T, dmgA, dmgB, cFA, cFB, asA, asB, b.firstShotUsed ? 0 : wA, b.firstShotUsed ? 0 : wB, false, regenA, regenB, A.hitpoints, B.hitpoints);
          const nA = r.hpA.filter(h => h > 0);
          const nB = r.hpB.filter(h => h > 0);
          if (nA.length > 0 && nB.length > 0) {
            nextActive.push({ hpA: nA, hpB: nB, firstShotUsed: true });
          } else {
            for (const hp of nA) {
              if (nextActive.length > 0) nextActive[Math.floor(rng() * nextActive.length)].hpA.push(hp);
              else pendingA.push(hp);
            }
            for (const hp of nB) {
              if (nextActive.length > 0) nextActive[Math.floor(rng() * nextActive.length)].hpB.push(hp);
              else pendingB.push(hp);
            }
          }
        }

        if (nextActive.length === 0 && pendingA.length > 0 && pendingB.length > 0) {
          const newBatches = createBatchesGrouped(pendingA, pendingB);
          pendingA.length = 0; pendingB.length = 0;
          for (const b of newBatches) {
            if (b.hpA.length > 0 && b.hpB.length > 0)
              nextActive.push({ hpA: b.hpA.slice(), hpB: b.hpB.slice(), firstShotUsed: false });
            else { pendingA.push(...b.hpA); pendingB.push(...b.hpB); }
          }
        }
        for (const hp of pendingA.splice(0)) {
          if (nextActive.length > 0) nextActive[Math.floor(rng() * nextActive.length)].hpA.push(hp);
          else pendingA.push(hp);
        }
        for (const hp of pendingB.splice(0)) {
          if (nextActive.length > 0) nextActive[Math.floor(rng() * nextActive.length)].hpB.push(hp);
          else pendingB.push(hp);
        }
        active.length = 0;
        active.push(...nextActive);
      }

      const finalA = [...pendingA, ...active.flatMap(b => b.hpA)].filter(h => h > 0);
      const finalB = [...pendingB, ...active.flatMap(b => b.hpB)].filter(h => h > 0);

      results.push(buildBatchResult(
        finalA.length, finalB.length,
        survivingHp(A, finalA), survivingHp(B, finalB),
        multA, multB, totalCostA, totalCostB,
      ));
      if (timeElapsed > 0) durations.push(timeElapsed);
    }

    const nWinA = results.filter(r => r.winner === 'attacker').length;
    const nWinB = results.filter(r => r.winner === 'defender').length;
    const nDraw = results.filter(r => r.winner === 'draw').length;
    const n = results.length;
    const mcDistribution: MCDistribution = {
      winRateA: nWinA / n, winRateB: nWinB / n, drawRate: nDraw / n, iterations: n,
      durationMin: durations.length ? Math.min(...durations) : undefined,
      durationMax: durations.length ? Math.max(...durations) : undefined,
      whenAWins: computeMCWinnerStats(results, 'attacker'),
      whenBWins: computeMCWinnerStats(results, 'defender'),
    };
    const modeWinner = nWinA >= nWinB && nWinA >= nDraw ? 'attacker'
      : nWinB > nWinA && nWinB >= nDraw ? 'defender' : 'draw';
    const modeResults = results.filter(r => r.winner === modeWinner);
    modeResults.sort((a, b) =>
      (b.winnerUnitsRemaining ?? 0) - (a.winnerUnitsRemaining ?? 0) ||
      (b.winnerHpRemaining ?? 0) - (a.winnerHpRemaining ?? 0)
    );
    return { ...modeResults[Math.floor(modeResults.length / 2)], mcDistribution };
  },
};

// Asymmetric focus-fire: ranged concentrates all fire on one melee target at a time (focusFireModel
// behavior); melee distributes in batches via round-robin (i % nRanged).
// When nMelee < nRanged × 3, ceil(nMelee/nRanged) ≤ 3 — the max-3 constraint is satisfied
// automatically. When nMelee ≥ nRanged × 3 batches can grow beyond 3 (no explicit cap).
// Symmetric cases (both ranged or both melee) fall back to focusFireModel.
export const focusFireAsymmetricModel: MultiUnitModel = {
  resolve(A, B, metricsA, metricsB, { multA, multB, totalCostA, totalCostB }) {
    const folded = foldedCycleDamage(A, B, metricsA, metricsB);
    if (!folded)
      return aggregatedDPSModel.resolve(A, B, metricsA, metricsB, { multA, multB, totalCostA, totalCostB });
    const { dmgA, dmgB, fDmgA, fDmgB, asA, asB, regenA, regenB } = folded;

    const isMeleeA = getMaxRange(A) < 1;
    const isMeleeB = getMaxRange(B) < 1;

    if (isMeleeA === isMeleeB)
      return focusFireModel.resolve(A, B, metricsA, metricsB, { multA, multB, totalCostA, totalCostB });

    // Forced grouping (one side ≤1 unit ⇒ necessarily a single batch): no concentration vs
    // distribution choice, so resolve via the shared single-batch engine — identical to
    // "Attack move" at e.g. 1v2 (1 ranged vs 2 melee).
    if (Math.min(multA, multB) <= 1)
      return resolveFocusFireSingleBatch(A, B, metricsA, metricsB, { multA, multB, totalCostA, totalCostB });

    const wA = A.weapons[0]?.durations?.windup ?? 0;
    const wB = B.weapons[0]?.durations?.windup ?? 0;
    const startHpA = A.hitpoints * (A.hpStartFraction ?? 1);
    const startHpB = B.hitpoints * (B.hpStartFraction ?? 1);

    const concIsA = !isMeleeA;
    const { hpConc, hpDist } = simulateAsymmetricFF(
      concIsA ? multA : multB, concIsA ? startHpA : startHpB,
      concIsA ? dmgA : dmgB, concIsA ? fDmgA : fDmgB,
      concIsA ? asA : asB, concIsA ? wA : wB,
      concIsA ? multB : multA, concIsA ? startHpB : startHpA,
      concIsA ? dmgB : dmgA, concIsA ? fDmgB : fDmgA,
      concIsA ? asB : asA, concIsA ? wB : wA,
      concIsA ? regenA : regenB, concIsA ? A.hitpoints : B.hitpoints,
      concIsA ? regenB : regenA, concIsA ? B.hitpoints : A.hitpoints,
    );
    const rC = hpConc.filter(h => h > 0).length;
    const rD = hpDist.filter(h => h > 0).length;
    const tC = survivingHp(concIsA ? A : B, hpConc);
    const tD = survivingHp(concIsA ? B : A, hpDist);
    return buildBatchResult(
      concIsA ? rC : rD, concIsA ? rD : rC,
      concIsA ? tC : tD, concIsA ? tD : tC,
      multA, multB, totalCostA, totalCostB,
    );
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// KITING FOCUS-FIRE MODELS
// ─────────────────────────────────────────────────────────────────────────────

// Simulates ranged focus fire during the approach phase.
// Ranged fires `totalShots` shots of `dmgPerShot` at melee units sequentially (focus fire).
// Returns: how many melee survive and the HP of the last-targeted unit (partial damage).
function computeApproachFocusFirePhase(
  nMelee: number,
  meleeHpPerUnit: number,
  totalShots: number,
  dmgPerShot: number,
): { survivingMelee: number; lastTargetHp: number } {
  if (dmgPerShot <= 0 || totalShots <= 0 || meleeHpPerUnit <= 0) {
    return { survivingMelee: nMelee, lastTargetHp: meleeHpPerUnit };
  }
  const totalDamage = totalShots * dmgPerShot;
  const killed = Math.min(nMelee, Math.floor(totalDamage / meleeHpPerUnit));
  if (killed >= nMelee) return { survivingMelee: 0, lastTargetHp: 0 };
  const lastTargetHp = meleeHpPerUnit - (totalDamage - killed * meleeHpPerUnit);
  return { survivingMelee: nMelee - killed, lastTargetHp };
}

// Asymmetric focus fire accepting pre-built HP arrays (for mixed-HP approach survivors).
// Ranged (conc) concentrates fire on one melee target at a time; melee (dist) distributes.
// Identical to simulateAsymmetricFF but takes HP arrays instead of (n, startHp) pairs.
function simulateAsymmetricFFMixed(
  hpConcArr: number[],
  dmgConc: number, fDmgConc: number, asConc: number, wConc: number,
  hpDistArr: number[],
  dmgDist: number, fDmgDist: number, asDist: number, wDist: number,
  regenConc = 0, maxHpConc = Infinity,
  regenDist = 0, maxHpDist = Infinity,
): { hpConc: number[]; hpDist: number[] } {
  const nConc = hpConcArr.length;
  const nDist = hpDistArr.length;
  const hpConc = [...hpConcArr];
  const hpDist = [...hpDistArr];
  const aliveConc: boolean[] = Array(nConc).fill(true);
  const aliveDist: boolean[] = Array(nDist).fill(true);
  const distTargets: number[] = Array.from({ length: nDist }, (_, i) => i % nConc);

  let concFocus = 0;
  let remConc = nConc, remDist = nDist;
  let tConc = wConc, tDist = wDist;
  let kConc = 0, kDist = 0;

  function nextAliveConc(fromIdx: number): number {
    for (let c = 1; c <= nConc; c++) {
      const idx = (fromIdx + c) % nConc;
      if (aliveConc[idx]) return idx;
    }
    return -1;
  }

  while (concFocus < nDist && !aliveDist[concFocus]) concFocus++;

  const MAX_ITER = (nConc + nDist) * 300 + 100;
  let tPrev = 0;
  for (let iter = 0; iter < MAX_ITER; iter++) {
    if (concFocus >= nDist || remConc <= 0) break;

    const fireConc = tConc <= tDist;
    const fireDist = tDist <= tConc;

    // Self-regen since the previous event, on every unit still alive (per-unit, never scaled by
    // the opposing count). Applied before this event's volleys land.
    const tNow = Math.min(tConc, tDist);
    const dt = Math.max(0, tNow - tPrev);
    tPrev = tNow;
    if (dt > 0) {
      if (regenConc !== 0) {
        for (let i = 0; i < nConc; i++) if (aliveConc[i]) hpConc[i] = Math.min(maxHpConc, hpConc[i] + regenConc * dt);
      }
      if (regenDist !== 0) {
        for (let i = 0; i < nDist; i++) if (aliveDist[i]) hpDist[i] = Math.min(maxHpDist, hpDist[i] + regenDist * dt);
      }
    }

    if (fireConc) {
      hpDist[concFocus] -= remConc * (kConc === 0 ? fDmgConc : dmgConc);
      kConc++; tConc = wConc + kConc * asConc;
    }
    if (fireDist) {
      const dmg = kDist === 0 ? fDmgDist : dmgDist;
      for (let i = 0; i < nDist; i++) {
        if (!aliveDist[i]) continue;
        const t = distTargets[i];
        if (t >= 0 && aliveConc[t]) hpConc[t] -= dmg;
      }
      kDist++; tDist = wDist + kDist * asDist;
    }

    if (aliveDist[concFocus] && hpDist[concFocus] <= 0) {
      aliveDist[concFocus] = false; remDist--;
      concFocus++;
      while (concFocus < nDist && !aliveDist[concFocus]) concFocus++;
    }
    for (let i = 0; i < nConc; i++) {
      if (aliveConc[i] && hpConc[i] <= 0) {
        aliveConc[i] = false; remConc--;
        const next = nextAliveConc(i);
        for (let j = 0; j < nDist; j++) {
          if (distTargets[j] === i) distTargets[j] = next;
        }
      }
    }
  }
  return { hpConc, hpDist };
}

// 1v1 kiting with focus-fire approach phase.
// Approach: ranged fires free shots (focus fire). If melee dies → ranged wins immediately.
// Contact: focusFireAsymmetricModel (symmetric cases fall back to focusFireModel).
export function computeVersusKitingFocusFire(
  a: AoE4Unit | UnifiedVariation,
  b: AoE4Unit | UnifiedVariation,
  activeAbilitiesA?: string[],
  activeAbilitiesB?: string[],
  chargeBonusA: number = 0,
  chargeBonusB: number = 0,
  startDistance: number = START_DISTANCE,
): VersusResult {
  let A = toCombatEntity(a, activeAbilitiesA);
  let B = toCombatEntity(b, activeAbilitiesB);

  const isMeleeA = getMaxRange(A) < 1;
  const isMeleeB = getMaxRange(B) < 1;
  const costA = totalCost(A);
  const costB = totalCost(B);
  const mults = { multA: 1, multB: 1, totalCostA: costA, totalCostB: costB };

  // Symmetric or no distance: no approach phase
  if (isMeleeA === isMeleeB || startDistance <= 0) {
    [A, B] = applyHealthBasedAbilities(A, B, chargeBonusA, chargeBonusB);
    const metricsA = computeMetrics(A, B, chargeBonusA, 1, 1, true);
    const metricsB = computeMetrics(B, A, chargeBonusB, 1, 1, true);
    const model = isMeleeA === isMeleeB ? focusFireModel : focusFireAsymmetricModel;
    return { attacker: metricsA, defender: metricsB, ...model.resolve(A, B, metricsA, metricsB, mults) };
  }

  const meleeIsA = isMeleeA;
  const meleeEnt = meleeIsA ? A : B;
  const rangedEnt = meleeIsA ? B : A;
  const chargeBonusRanged = meleeIsA ? chargeBonusB : chargeBonusA;

  if (canPermanentlyKite(rangedEnt, meleeEnt)) {
    const metricsA = computeMetrics(A, B, chargeBonusA, 1, 1, true);
    const metricsB = computeMetrics(B, A, chargeBonusB, 1, 1, true);
    const winner: "attacker" | "defender" = meleeIsA ? "defender" : "attacker";
    return { attacker: metricsA, defender: metricsB, winner, winnerHpRemaining: rangedEnt.hitpoints * (rangedEnt.hpStartFraction ?? 1) };
  }

  // Full kiting model: approach + kiting cycles (mirrors applyKitingToMetrics)
  const prelimMetrics = computeMetrics(rangedEnt, meleeEnt, chargeBonusRanged, 1, 1, false);
  const rangedRange = getMaxRange(rangedEnt);
  const asRanged = (getRangedWeapon(rangedEnt)?.speed ?? rangedEnt.weapons[0]?.speed ?? 0) * (1 + (meleeEnt.opponentAttackSpeedDebuff ?? 0));
  const hasMeleeCharge = meleeEnt.activeAbilities?.includes('charge-attack') ?? false;
  const effectiveMeleeSpeed = hasMeleeCharge ? meleeEnt.moveSpeed * 1.2 : meleeEnt.moveSpeed;
  const d_approach = Math.max(0, startDistance - rangedRange);
  const t_approach = effectiveMeleeSpeed > 0 ? d_approach / effectiveMeleeSpeed : 0;
  const wRangedFF = getRangedWeapon(rangedEnt)?.durations?.windup ?? 0;
  const approachTravelTimeFF = isArcher(rangedEnt) ? ARCHER_TRAVEL_TIME : 0;
  const shotsDeadlineFF = t_approach - approachTravelTimeFF;
  const freeHits = asRanged > 0 && shotsDeadlineFF >= wRangedFF
    ? Math.floor((shotsDeadlineFF - wRangedFF) / asRanged) + 1
    : 0;
  const d_kite_start = Math.min(startDistance, rangedRange);
  const retreatTime = getRetreatTime(rangedEnt);
  const absDelta = Math.abs(rangedEnt.moveSpeed * retreatTime - effectiveMeleeSpeed * asRanged);
  const n_kite = asRanged > 0 && absDelta > 0 ? Math.ceil(d_kite_start / absDelta) : 0;
  const t_kite = n_kite * asRanged;
  const contactTimeFull = t_approach + t_kite;
  const preContactShots = freeHits + n_kite;

  const meleeHpFull = meleeEnt.hitpoints;
  const meleeHpStart = meleeHpFull * (meleeEnt.hpStartFraction ?? 1);

  let contactMeleeEnt = meleeEnt;
  let effectiveShots = 0;

  const approachDmg = prelimMetrics.effectiveDamagePerHit !== null
    ? approachDamagePerShot(rangedEnt, meleeEnt, prelimMetrics.effectiveDamagePerHit, asRanged)
    : null;
  if (preContactShots > 0 && approachDmg !== null && approachDmg > 0) {
    const { survivingMelee, lastTargetHp } = computeApproachFocusFirePhase(
      1, meleeHpStart, preContactShots, approachDmg,
    );
    if (survivingMelee === 0) {
      const kitingNote = `approach ${round(t_approach, 1)}s (+${freeHits} free hits) · kiting ${round(t_kite, 1)}s (+${n_kite} hits) · contact t=${round(contactTimeFull, 1)}s`;
      let metricsA = computeMetrics(A, B, chargeBonusA, 1, 1, true);
      let metricsB = computeMetrics(B, A, chargeBonusB, 1, 1, true);
      if (meleeIsA) {
        metricsA = { ...metricsA, formula: metricsA.formula + ` [Dies before contact]` };
        metricsB = { ...metricsB, formula: metricsB.formula + ` [Kiting: ${kitingNote}]` };
      } else {
        metricsA = { ...metricsA, formula: metricsA.formula + ` [Kiting: ${kitingNote}]` };
        metricsB = { ...metricsB, formula: metricsB.formula + ` [Dies before contact]` };
      }
      const winner: "attacker" | "defender" = meleeIsA ? "defender" : "attacker";
      return { attacker: metricsA, defender: metricsB, winner, winnerHpRemaining: rangedEnt.hitpoints * (rangedEnt.hpStartFraction ?? 1) };
    }
    contactMeleeEnt = { ...meleeEnt, hpStartFraction: Math.max(1 / meleeHpFull, lastTargetHp / meleeHpFull) };
    effectiveShots = preContactShots;
  }

  const [contactA, contactB] = applyHealthBasedAbilities(
    meleeIsA ? contactMeleeEnt : rangedEnt, meleeIsA ? rangedEnt : contactMeleeEnt, chargeBonusA, chargeBonusB);
  let metricsA = computeMetrics(contactA, contactB, chargeBonusA, 1, 1, true);
  let metricsB = computeMetrics(contactB, contactA, chargeBonusB, 1, 1, true);
  if (effectiveShots > 0) {
    const kitingNote = `approach ${round(t_approach, 1)}s (+${freeHits} free hits) · kiting ${round(t_kite, 1)}s (+${n_kite} hits) · contact t=${round(contactTimeFull, 1)}s`;
    if (meleeIsA) {
      metricsA = { ...metricsA, formula: metricsA.formula + ` [contact at t=${round(contactTimeFull, 1)}s]` };
      metricsB = { ...metricsB, approachShots: effectiveShots, formula: metricsB.formula + ` [Kiting: ${kitingNote}]` };
    } else {
      metricsA = { ...metricsA, approachShots: effectiveShots, formula: metricsA.formula + ` [Kiting: ${kitingNote}]` };
      metricsB = { ...metricsB, formula: metricsB.formula + ` [contact at t=${round(contactTimeFull, 1)}s]` };
    }
  }

  return { attacker: metricsA, defender: metricsB, ...focusFireAsymmetricModel.resolve(contactA, contactB, metricsA, metricsB, mults) };
}

// Equal-cost kiting with focus-fire approach phase.
// Approach: ranged focus-fires melee units sequentially; killed units are removed.
// The last-targeted survivor enters contact first (partial HP), others remain at full HP.
// Contact: asymmetric focus fire (simulateAsymmetricFFMixed) with mixed-HP melee array.
export function computeVersusAtEqualCostKitingFocusFire(
  a: AoE4Unit | UnifiedVariation,
  b: AoE4Unit | UnifiedVariation,
  activeAbilitiesA?: string[],
  activeAbilitiesB?: string[],
  chargeBonusA: number = 0,
  chargeBonusB: number = 0,
  startDistance: number = START_DISTANCE,
  customMults?: { multA: number; multB: number },
): VersusResult & { multipliers: { multA: number; multB: number; totalCostA: number; totalCostB: number } } {
  const [A, B] = applyHealthBasedAbilities(toCombatEntity(a, activeAbilitiesA), toCombatEntity(b, activeAbilitiesB), chargeBonusA, chargeBonusB);

  const costA = totalCost(A);
  const costB = totalCost(B);
  const multipliers = customMults
    ? { multA: customMults.multA, multB: customMults.multB, totalCostA: customMults.multA * costA, totalCostB: customMults.multB * costB }
    : calculateEqualCostMultipliers(costA, costB);

  const isMeleeA = getMaxRange(A) < 1;
  const isMeleeB = getMaxRange(B) < 1;

  const metricsA = computeMetrics(A, B, chargeBonusA, multipliers.multA, multipliers.multB);
  const metricsB = computeMetrics(B, A, chargeBonusB, multipliers.multB, multipliers.multA);

  // Symmetric or no distance: no approach phase
  if (isMeleeA === isMeleeB || startDistance <= 0) {
    const model = isMeleeA === isMeleeB ? focusFireModel : focusFireAsymmetricModel;
    return { attacker: metricsA, defender: metricsB, multipliers, ...model.resolve(A, B, metricsA, metricsB, multipliers) };
  }

  const meleeIsA = isMeleeA;
  const meleeEnt = meleeIsA ? A : B;
  const rangedEnt = meleeIsA ? B : A;
  const multMelee = meleeIsA ? multipliers.multA : multipliers.multB;
  const multRanged = meleeIsA ? multipliers.multB : multipliers.multA;
  const metRanged = meleeIsA ? metricsB : metricsA;

  if (canPermanentlyKite(rangedEnt, meleeEnt)) {
    const rangedHpStart = rangedEnt.hitpoints * (rangedEnt.hpStartFraction ?? 1);
    const winner: "attacker" | "defender" = meleeIsA ? "defender" : "attacker";
    return {
      attacker: metricsA, defender: metricsB, multipliers, winner,
      winnerHpRemaining: multRanged * rangedHpStart,
      winnerUnitsRemaining: multRanged,
      resourceDifference: multRanged * (meleeIsA ? costB : costA),
    };
  }

  // Approach shots
  const rangedRange = getMaxRange(rangedEnt);
  const T_free = Math.min(startDistance, rangedRange) / Math.max(0.1, meleeEnt.moveSpeed);
  const asRanged = (getRangedWeapon(rangedEnt)?.speed ?? rangedEnt.weapons[0]?.speed ?? 0) * (1 + (meleeEnt.opponentAttackSpeedDebuff ?? 0));
  const wRanged = getRangedWeapon(rangedEnt)?.durations?.windup ?? 0;
  const shotsDeadline = T_free - (isArcher(rangedEnt) ? ARCHER_TRAVEL_TIME : 0);
  const shots = asRanged > 0 && shotsDeadline >= wRanged
    ? Math.floor((shotsDeadline - wRanged) / asRanged) + 1
    : 0;

  const meleeHpFull = meleeEnt.hitpoints;
  const meleeHpStart = meleeHpFull * (meleeEnt.hpStartFraction ?? 1);
  const rangedHpStart = rangedEnt.hitpoints * (rangedEnt.hpStartFraction ?? 1);

  const hitPerShot = metRanged.effectiveDamagePerHit;
  const dmgPerShot = hitPerShot !== null
    ? approachDamagePerShot(rangedEnt, meleeEnt, hitPerShot, asRanged, multRanged)
    : null;
  if (shots <= 0 || dmgPerShot === null || dmgPerShot <= 0) {
    return { attacker: metricsA, defender: metricsB, multipliers, ...focusFireAsymmetricModel.resolve(A, B, metricsA, metricsB, multipliers) };
  }

  const { survivingMelee, lastTargetHp } = computeApproachFocusFirePhase(
    multMelee, meleeHpStart, multRanged * shots, dmgPerShot,
  );

  if (survivingMelee === 0) {
    const winner: "attacker" | "defender" = meleeIsA ? "defender" : "attacker";
    return {
      attacker: metricsA, defender: metricsB, multipliers, winner,
      winnerHpRemaining: multRanged * rangedHpStart,
      winnerUnitsRemaining: multRanged,
      resourceDifference: multRanged * (meleeIsA ? costB : costA),
    };
  }

  // Mixed HP array: partial-HP unit first (ranged will continue focus-firing it), then full-HP survivors
  const meleeHpArr = [lastTargetHp, ...Array(survivingMelee - 1).fill(meleeHpStart)];
  const rangedHpArr = Array(multRanged).fill(rangedHpStart);

  const concIsA = !meleeIsA; // ranged = conc (concentrates fire)
  const asConc = concIsA
    ? (A.weapons[0]?.speed ?? 0) * (1 + (B.opponentAttackSpeedDebuff ?? 0))
    : (B.weapons[0]?.speed ?? 0) * (1 + (A.opponentAttackSpeedDebuff ?? 0));
  const asDist = concIsA
    ? (B.weapons[0]?.speed ?? 0) * (1 + (A.opponentAttackSpeedDebuff ?? 0))
    : (A.weapons[0]?.speed ?? 0) * (1 + (B.opponentAttackSpeedDebuff ?? 0));
  // Attacker-owned poison/thorns folded into each side's cycle — same rule as foldedCycleDamage,
  // spelled out here because this block is already mapped to ranged/melee rather than A/B.
  const contConc = timeBasedDps(rangedEnt, meleeEnt) * asConc;
  const contDist = timeBasedDps(meleeEnt, rangedEnt) * asDist;
  const dmgConc = (concIsA ? (metricsA.effectiveDamagePerHit ?? 0) : (metricsB.effectiveDamagePerHit ?? 0)) + contConc;
  const dmgDist = (concIsA ? (metricsB.effectiveDamagePerHit ?? 0) : (metricsA.effectiveDamagePerHit ?? 0)) + contDist;
  const fDmgConc = (concIsA ? (metricsA.firstHitDamage ?? dmgConc - contConc) : (metricsB.firstHitDamage ?? dmgConc - contConc)) + contConc;
  const fDmgDist = (concIsA ? (metricsB.firstHitDamage ?? dmgDist - contDist) : (metricsA.firstHitDamage ?? dmgDist - contDist)) + contDist;
  const wConc = concIsA ? (A.weapons[0]?.durations?.windup ?? 0) : (B.weapons[0]?.durations?.windup ?? 0);
  const wDist = concIsA ? (B.weapons[0]?.durations?.windup ?? 0) : (A.weapons[0]?.durations?.windup ?? 0);

  // conc is always the ranged side, dist always the melee side (the dmg/speed/windup params
  // above are already mapped to ranged/melee via concIsA), so the HP arrays are unconditional.
  const { hpConc, hpDist } = simulateAsymmetricFFMixed(
    rangedHpArr, dmgConc, fDmgConc, asConc, wConc,
    meleeHpArr, dmgDist, fDmgDist, asDist, wDist,
    selfRegenPerSec(rangedEnt, asConc), rangedEnt.hitpoints,
    selfRegenPerSec(meleeEnt, asDist), meleeEnt.hitpoints,
  );

  const rC = hpConc.filter(h => h > 0).length;
  const rD = hpDist.filter(h => h > 0).length;
  const tC = survivingHp(rangedEnt, hpConc);
  const tD = survivingHp(meleeEnt, hpDist);
  const rA = concIsA ? rC : rD;
  const rB = concIsA ? rD : rC;
  const tA = concIsA ? tC : tD;
  const tB = concIsA ? tD : tC;

  // Per-unit cost unchanged; adjust counts for resource calculation
  const adjMultA = meleeIsA ? survivingMelee : multRanged;
  const adjMultB = meleeIsA ? multRanged : survivingMelee;
  const resolved = buildBatchResult(rA, rB, tA, tB, adjMultA, adjMultB, adjMultA * costA, adjMultB * costB);

  return { attacker: metricsA, defender: metricsB, multipliers, ...resolved };
}

// 1v1 kiting + Attack Move: approach phase (ranged focus-fires melee), contact via focusFireAsymmetricModel (same as focusFireKiting — 1v1 MC adds no variance).
export function computeVersusKitingBatchesMC(
  a: AoE4Unit | UnifiedVariation,
  b: AoE4Unit | UnifiedVariation,
  activeAbilitiesA?: string[],
  activeAbilitiesB?: string[],
  chargeBonusA: number = 0,
  chargeBonusB: number = 0,
  startDistance: number = START_DISTANCE,
): VersusResult {
  let A = toCombatEntity(a, activeAbilitiesA);
  let B = toCombatEntity(b, activeAbilitiesB);

  const isMeleeA = getMaxRange(A) < 1;
  const isMeleeB = getMaxRange(B) < 1;
  const costA = totalCost(A);
  const costB = totalCost(B);
  const mults = { multA: 1, multB: 1, totalCostA: costA, totalCostB: costB };

  if (isMeleeA === isMeleeB || startDistance <= 0) {
    [A, B] = applyHealthBasedAbilities(A, B, chargeBonusA, chargeBonusB);
    const metricsA = computeMetrics(A, B, chargeBonusA, 1, 1, true);
    const metricsB = computeMetrics(B, A, chargeBonusB, 1, 1, true);
    const model = isMeleeA === isMeleeB ? focusFireModel : focusFireAsymmetricModel;
    return { attacker: metricsA, defender: metricsB, ...model.resolve(A, B, metricsA, metricsB, mults) };
  }

  const meleeIsA = isMeleeA;
  const meleeEnt = meleeIsA ? A : B;
  const rangedEnt = meleeIsA ? B : A;
  const chargeBonusRanged = meleeIsA ? chargeBonusB : chargeBonusA;

  if (canPermanentlyKite(rangedEnt, meleeEnt)) {
    const metricsA = computeMetrics(A, B, chargeBonusA, 1, 1, true);
    const metricsB = computeMetrics(B, A, chargeBonusB, 1, 1, true);
    const winner: "attacker" | "defender" = meleeIsA ? "defender" : "attacker";
    return { attacker: metricsA, defender: metricsB, winner, winnerHpRemaining: rangedEnt.hitpoints * (rangedEnt.hpStartFraction ?? 1) };
  }

  // Full kiting model: approach + kiting cycles (mirrors applyKitingToMetrics)
  const prelimMetrics = computeMetrics(rangedEnt, meleeEnt, chargeBonusRanged, 1, 1, false);
  const rangedRange = getMaxRange(rangedEnt);
  const asRanged = (getRangedWeapon(rangedEnt)?.speed ?? rangedEnt.weapons[0]?.speed ?? 0) * (1 + (meleeEnt.opponentAttackSpeedDebuff ?? 0));
  const hasMeleeCharge = meleeEnt.activeAbilities?.includes('charge-attack') ?? false;
  const effectiveMeleeSpeed = hasMeleeCharge ? meleeEnt.moveSpeed * 1.2 : meleeEnt.moveSpeed;
  const d_approach = Math.max(0, startDistance - rangedRange);
  const t_approach = effectiveMeleeSpeed > 0 ? d_approach / effectiveMeleeSpeed : 0;
  const wRangedFF = getRangedWeapon(rangedEnt)?.durations?.windup ?? 0;
  const approachTravelTimeFF = isArcher(rangedEnt) ? ARCHER_TRAVEL_TIME : 0;
  const shotsDeadlineFF = t_approach - approachTravelTimeFF;
  const freeHits = asRanged > 0 && shotsDeadlineFF >= wRangedFF
    ? Math.floor((shotsDeadlineFF - wRangedFF) / asRanged) + 1
    : 0;
  const d_kite_start = Math.min(startDistance, rangedRange);
  const retreatTime = getRetreatTime(rangedEnt);
  const absDelta = Math.abs(rangedEnt.moveSpeed * retreatTime - effectiveMeleeSpeed * asRanged);
  const n_kite = asRanged > 0 && absDelta > 0 ? Math.ceil(d_kite_start / absDelta) : 0;
  const t_kite = n_kite * asRanged;
  const contactTimeFull = t_approach + t_kite;
  const preContactShots = freeHits + n_kite;

  const meleeHpFull = meleeEnt.hitpoints;
  const meleeHpStart = meleeHpFull * (meleeEnt.hpStartFraction ?? 1);

  let contactMeleeEnt = meleeEnt;
  let effectiveShots = 0;

  const approachDmg = prelimMetrics.effectiveDamagePerHit !== null
    ? approachDamagePerShot(rangedEnt, meleeEnt, prelimMetrics.effectiveDamagePerHit, asRanged)
    : null;
  if (preContactShots > 0 && approachDmg !== null && approachDmg > 0) {
    const { survivingMelee, lastTargetHp } = computeApproachFocusFirePhase(
      1, meleeHpStart, preContactShots, approachDmg,
    );
    if (survivingMelee === 0) {
      const kitingNote = `approach ${round(t_approach, 1)}s (+${freeHits} free hits) · kiting ${round(t_kite, 1)}s (+${n_kite} hits) · contact t=${round(contactTimeFull, 1)}s`;
      let metricsA = computeMetrics(A, B, chargeBonusA, 1, 1, true);
      let metricsB = computeMetrics(B, A, chargeBonusB, 1, 1, true);
      if (meleeIsA) {
        metricsA = { ...metricsA, formula: metricsA.formula + ` [Dies before contact]` };
        metricsB = { ...metricsB, formula: metricsB.formula + ` [Kiting: ${kitingNote}]` };
      } else {
        metricsA = { ...metricsA, formula: metricsA.formula + ` [Kiting: ${kitingNote}]` };
        metricsB = { ...metricsB, formula: metricsB.formula + ` [Dies before contact]` };
      }
      const winner: "attacker" | "defender" = meleeIsA ? "defender" : "attacker";
      return { attacker: metricsA, defender: metricsB, winner, winnerHpRemaining: rangedEnt.hitpoints * (rangedEnt.hpStartFraction ?? 1) };
    }
    contactMeleeEnt = { ...meleeEnt, hpStartFraction: Math.max(1 / meleeHpFull, lastTargetHp / meleeHpFull) };
    effectiveShots = preContactShots;
  }

  const [contactA, contactB] = applyHealthBasedAbilities(
    meleeIsA ? contactMeleeEnt : rangedEnt, meleeIsA ? rangedEnt : contactMeleeEnt, chargeBonusA, chargeBonusB);
  let metricsA = computeMetrics(contactA, contactB, chargeBonusA, 1, 1, true);
  let metricsB = computeMetrics(contactB, contactA, chargeBonusB, 1, 1, true);
  if (effectiveShots > 0) {
    const kitingNote = `approach ${round(t_approach, 1)}s (+${freeHits} free hits) · kiting ${round(t_kite, 1)}s (+${n_kite} hits) · contact t=${round(contactTimeFull, 1)}s`;
    if (meleeIsA) {
      metricsA = { ...metricsA, formula: metricsA.formula + ` [contact at t=${round(contactTimeFull, 1)}s]` };
      metricsB = { ...metricsB, approachShots: effectiveShots, formula: metricsB.formula + ` [Kiting: ${kitingNote}]` };
    } else {
      metricsA = { ...metricsA, approachShots: effectiveShots, formula: metricsA.formula + ` [Kiting: ${kitingNote}]` };
      metricsB = { ...metricsB, formula: metricsB.formula + ` [contact at t=${round(contactTimeFull, 1)}s]` };
    }
  }

  return { attacker: metricsA, defender: metricsB, ...focusFireAsymmetricModel.resolve(contactA, contactB, metricsA, metricsB, mults) };
}

// Equal-cost kiting + Attack Move: approach phase (ranged focus-fires melee), contact via Batches MC
// with mixed-HP melee array (last-targeted unit enters at partial HP).
export function computeVersusAtEqualCostKitingBatchesMC(
  a: AoE4Unit | UnifiedVariation,
  b: AoE4Unit | UnifiedVariation,
  activeAbilitiesA?: string[],
  activeAbilitiesB?: string[],
  chargeBonusA: number = 0,
  chargeBonusB: number = 0,
  startDistance: number = START_DISTANCE,
  customMults?: { multA: number; multB: number },
): VersusResult & { multipliers: { multA: number; multB: number; totalCostA: number; totalCostB: number } } {
  const [A, B] = applyHealthBasedAbilities(toCombatEntity(a, activeAbilitiesA), toCombatEntity(b, activeAbilitiesB), chargeBonusA, chargeBonusB);

  const costA = totalCost(A);
  const costB = totalCost(B);
  const multipliers = customMults
    ? { multA: customMults.multA, multB: customMults.multB, totalCostA: customMults.multA * costA, totalCostB: customMults.multB * costB }
    : calculateEqualCostMultipliers(costA, costB);

  const isMeleeA = getMaxRange(A) < 1;
  const isMeleeB = getMaxRange(B) < 1;

  const metricsA = computeMetrics(A, B, chargeBonusA, multipliers.multA, multipliers.multB);
  const metricsB = computeMetrics(B, A, chargeBonusB, multipliers.multB, multipliers.multA);

  if (isMeleeA === isMeleeB || startDistance <= 0) {
    const model = isMeleeA === isMeleeB ? focusFireBatchesMCModel : focusFireBatchesMCAsymmetricModel;
    return { attacker: metricsA, defender: metricsB, multipliers, ...model.resolve(A, B, metricsA, metricsB, multipliers) };
  }

  const meleeIsA = isMeleeA;
  const meleeEnt = meleeIsA ? A : B;
  const rangedEnt = meleeIsA ? B : A;
  const multMelee = meleeIsA ? multipliers.multA : multipliers.multB;
  const multRanged = meleeIsA ? multipliers.multB : multipliers.multA;
  const metRanged = meleeIsA ? metricsB : metricsA;

  if (canPermanentlyKite(rangedEnt, meleeEnt)) {
    const rangedHpStart = rangedEnt.hitpoints * (rangedEnt.hpStartFraction ?? 1);
    const winner: "attacker" | "defender" = meleeIsA ? "defender" : "attacker";
    return {
      attacker: metricsA, defender: metricsB, multipliers, winner,
      winnerHpRemaining: multRanged * rangedHpStart,
      winnerUnitsRemaining: multRanged,
      resourceDifference: multRanged * (meleeIsA ? costB : costA),
    };
  }

  const rangedRange = getMaxRange(rangedEnt);
  const T_free = Math.min(startDistance, rangedRange) / Math.max(0.1, meleeEnt.moveSpeed);
  const asRangedApproach = (getRangedWeapon(rangedEnt)?.speed ?? rangedEnt.weapons[0]?.speed ?? 0) * (1 + (meleeEnt.opponentAttackSpeedDebuff ?? 0));
  const wRangedApproach = getRangedWeapon(rangedEnt)?.durations?.windup ?? 0;
  const shotsDeadline = T_free - (isArcher(rangedEnt) ? ARCHER_TRAVEL_TIME : 0);
  const shots = asRangedApproach > 0 && shotsDeadline >= wRangedApproach
    ? Math.floor((shotsDeadline - wRangedApproach) / asRangedApproach) + 1
    : 0;

  const meleeHpFull = meleeEnt.hitpoints;
  const meleeHpStart = meleeHpFull * (meleeEnt.hpStartFraction ?? 1);
  const rangedHpStart = rangedEnt.hitpoints * (rangedEnt.hpStartFraction ?? 1);

  const hitPerShot = metRanged.effectiveDamagePerHit;
  const dmgPerShot = hitPerShot !== null
    ? approachDamagePerShot(rangedEnt, meleeEnt, hitPerShot, asRangedApproach, multRanged)
    : null;
  if (shots <= 0 || dmgPerShot === null || dmgPerShot <= 0) {
    return { attacker: metricsA, defender: metricsB, multipliers, ...focusFireBatchesMCAsymmetricModel.resolve(A, B, metricsA, metricsB, multipliers) };
  }

  const { survivingMelee, lastTargetHp } = computeApproachFocusFirePhase(
    multMelee, meleeHpStart, multRanged * shots, dmgPerShot,
  );

  if (survivingMelee === 0) {
    const winner: "attacker" | "defender" = meleeIsA ? "defender" : "attacker";
    return {
      attacker: metricsA, defender: metricsB, multipliers, winner,
      winnerHpRemaining: multRanged * rangedHpStart,
      winnerUnitsRemaining: multRanged,
      resourceDifference: multRanged * (meleeIsA ? costB : costA),
    };
  }

  // Mixed HP: partial-HP unit first (ranged continues focus-firing it), then full-HP survivors
  const meleeHpArr = [lastTargetHp, ...Array(survivingMelee - 1).fill(meleeHpStart)];
  const rangedHpArr = Array(multRanged).fill(rangedHpStart);

  const adjMultA = meleeIsA ? survivingMelee : multRanged;
  const adjMultB = meleeIsA ? multRanged : survivingMelee;

  // Contact phase: MC batch loop with mixed-HP melee array
  const folded = foldedCycleDamage(A, B, metricsA, metricsB);
  if (!folded) {
    const resolved = buildBatchResult(0, 0, 0, 0, adjMultA, adjMultB, adjMultA * costA, adjMultB * costB);
    return { attacker: metricsA, defender: metricsB, multipliers, ...resolved };
  }
  const { dmgA, dmgB, fDmgA, fDmgB, asA, asB, regenA, regenB } = folded;

  const wA = A.weapons[0]?.durations?.windup ?? 0;
  const wB = B.weapons[0]?.durations?.windup ?? 0;

  type ActiveBatch = { hpA: number[]; hpB: number[]; firstShotUsed: boolean };
  type IterResult = ReturnType<typeof buildBatchResult>;
  const results: IterResult[] = [];
  const durations: number[] = [];
  const MAX_STEPS = (adjMultA + adjMultB) * 2 + 10;
  seedRng(MC_SEED);

  for (let iter = 0; iter < MC_ITERATIONS; iter++) {
    let timeElapsed = 0;
    // Preserve meleeHpArr order (partial-HP unit first) — archer continues targeting same unit as during approach
    const active: ActiveBatch[] = [{
      hpA: meleeIsA ? meleeHpArr.slice() : rangedHpArr.slice(),
      hpB: meleeIsA ? rangedHpArr.slice() : meleeHpArr.slice(),
      firstShotUsed: false,
    }];

    const pendingA: number[] = [];
    const pendingB: number[] = [];

    for (let step = 0; step < MAX_STEPS && active.length > 0; step++) {
      const T = Math.min(...active.map(b => {
        const cFA = b.firstShotUsed ? dmgA : fDmgA;
        const cFB = b.firstShotUsed ? dmgB : fDmgB;
        return batchFirstDeathTime(b.hpA, b.hpB, dmgA, dmgB, cFA, cFB, asA, asB, b.firstShotUsed ? 0 : wA, b.firstShotUsed ? 0 : wB, regenA, regenB);
      }));
      if (!isFinite(T)) break;
      timeElapsed += T;

      const nextActive: ActiveBatch[] = [];
      for (const b of active) {
        const cFA = b.firstShotUsed ? dmgA : fDmgA;
        const cFB = b.firstShotUsed ? dmgB : fDmgB;
        const r = advanceBatchFF(b.hpA, b.hpB, T, dmgA, dmgB, cFA, cFB, asA, asB, b.firstShotUsed ? 0 : wA, b.firstShotUsed ? 0 : wB, false, regenA, regenB, A.hitpoints, B.hitpoints);
        const nA = r.hpA.filter(h => h > 0);
        const nB = r.hpB.filter(h => h > 0);
        if (nA.length > 0 && nB.length > 0) {
          nextActive.push({ hpA: nA, hpB: nB, firstShotUsed: true });
        } else {
          for (const hp of nA) {
            if (nextActive.length > 0) nextActive[Math.floor(rng() * nextActive.length)].hpA.push(hp);
            else pendingA.push(hp);
          }
          for (const hp of nB) {
            if (nextActive.length > 0) nextActive[Math.floor(rng() * nextActive.length)].hpB.push(hp);
            else pendingB.push(hp);
          }
        }
      }

      if (nextActive.length === 0 && pendingA.length > 0 && pendingB.length > 0) {
        const newBatches = createBatchesGrouped(pendingA, pendingB);
        pendingA.length = 0; pendingB.length = 0;
        for (const b of newBatches) {
          if (b.hpA.length > 0 && b.hpB.length > 0)
            nextActive.push({ hpA: b.hpA.slice(), hpB: b.hpB.slice(), firstShotUsed: false });
          else { pendingA.push(...b.hpA); pendingB.push(...b.hpB); }
        }
      }
      for (const hp of pendingA.splice(0)) {
        if (nextActive.length > 0) nextActive[Math.floor(rng() * nextActive.length)].hpA.push(hp);
        else pendingA.push(hp);
      }
      for (const hp of pendingB.splice(0)) {
        if (nextActive.length > 0) nextActive[Math.floor(rng() * nextActive.length)].hpB.push(hp);
        else pendingB.push(hp);
      }
      active.length = 0;
      active.push(...nextActive);
    }

    const finalA = [...pendingA, ...active.flatMap(b => b.hpA)].filter(h => h > 0);
    const finalB = [...pendingB, ...active.flatMap(b => b.hpB)].filter(h => h > 0);
    results.push(buildBatchResult(
      finalA.length, finalB.length,
      survivingHp(A, finalA), survivingHp(B, finalB),
      adjMultA, adjMultB, adjMultA * costA, adjMultB * costB,
    ));
    if (timeElapsed > 0) durations.push(timeElapsed);
  }

  const nWinA = results.filter(r => r.winner === 'attacker').length;
  const nWinB = results.filter(r => r.winner === 'defender').length;
  const nDraw = results.filter(r => r.winner === 'draw').length;
  const n = results.length;
  const mcDistribution: MCDistribution = {
    winRateA: nWinA / n,
    winRateB: nWinB / n,
    drawRate: nDraw / n,
    iterations: n,
    durationMin: durations.length ? Math.min(...durations) : undefined,
    durationMax: durations.length ? Math.max(...durations) : undefined,
    whenAWins: computeMCWinnerStats(results, 'attacker'),
    whenBWins: computeMCWinnerStats(results, 'defender'),
  };

  const modeWinner = nWinA >= nWinB && nWinA >= nDraw ? 'attacker'
    : nWinB > nWinA && nWinB >= nDraw ? 'defender'
      : 'draw';
  const modeResults = results.filter(r => r.winner === modeWinner);
  modeResults.sort((a, b) =>
    (b.winnerUnitsRemaining ?? 0) - (a.winnerUnitsRemaining ?? 0) ||
    (b.winnerHpRemaining ?? 0) - (a.winnerHpRemaining ?? 0)
  );
  const median = modeResults[Math.floor(modeResults.length / 2)];

  return { attacker: metricsA, defender: metricsB, multipliers, ...median, mcDistribution };
}

// ─────────────────────────────────────────────────────────────────────────────

// Find the minimum number of loser units needed to beat 1 winner unit, using focus-fire simulation.
// Uses focusFireAsymmetricModel for ranged-vs-melee fights, focusFireModel otherwise.
export function computeLoserUnitsToWin(
  versusResult: VersusResult,
  unitA: AoE4Unit | UnifiedVariation,
  unitB: AoE4Unit | UnifiedVariation,
  countA = 1,
  countB = 1,
  maxN = 25,
): number | undefined {
  if (versusResult.winner === 'draw') return undefined;

  const entityA = toCombatEntity(unitA);
  const entityB = toCombatEntity(unitB);

  const loserIsA = versusResult.winner === 'defender';
  const loserEntity = loserIsA ? entityA : entityB;
  const winnerEntity = loserIsA ? entityB : entityA;
  const metricsLoser = loserIsA ? versusResult.attacker : versusResult.defender;
  const metricsWinner = loserIsA ? versusResult.defender : versusResult.attacker;
  // The winner keeps its actual unit count; we search the minimum loser count that flips the result.
  const winnerCount = loserIsA ? countB : countA;
  const loserCount = loserIsA ? countA : countB;

  if (!metricsLoser.effectiveDamagePerHit || !metricsWinner.effectiveDamagePerHit) return undefined;

  const isRangedLoser = getMaxRange(loserEntity) >= 1;
  const isRangedWinner = getMaxRange(winnerEntity) >= 1;
  // Symmetric branch uses the deterministic focus-fire helper (NOT focusFireModel): the binary
  // search below needs stable results, and focusFireModel routes melee crowds to MC (noisy).
  const symmetricModel: MultiUnitModel = { resolve: resolveFocusFireDeterministic };
  const model = isRangedLoser !== isRangedWinner ? focusFireAsymmetricModel : symmetricModel;

  for (let n = loserCount + 1; n <= maxN; n++) {
    const r = model.resolve(loserEntity, winnerEntity, metricsLoser, metricsWinner, {
      multA: n, multB: winnerCount, totalCostA: n, totalCostB: winnerCount,
    });
    if (r.winner === 'attacker') return n;
  }

  return maxN;
}
