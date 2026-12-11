import {stageStatus,coveredSteps} from './progress.js';
import {materialStatus} from '../ingredients/allocation.js';

function tally(items, target) {
  return items.reduce((sum, row) => sum + target(row), 0);
}

// All totals derive from the current work revision, including its exact allocation.
export function teachingSummary(work) {
  const steps = stageStatus(work);
  const materials = materialStatus(work);
  const completed = steps.filter(step => step.done);
  const covered = coveredSteps(work);
  const available = steps.filter(step => step.allowed);
  const blocked = steps.filter(step => !step.covered && !step.allowed);
  const required = tally(materials, row => row.grams);
  const issued = tally(materials, row => row.issued);
  const stepTitle = id => steps.find(item => item.id === id).title;
  return {
    totalSteps: steps.length,
    completedSteps: completed.length,
    coveredSteps: covered.size,
    addon: Boolean(work.addon),
    minutes: tally(steps, step => step.minutes),
    elapsedMinutes: tally(completed, step => step.minutes),
    required,
    issued,
    outstanding: required - issued,
    available: available.map(step => step.id),
    blocked: blocked.map(step => ({
      id: step.id,
      missing: step.missing.map(food => {
        const row = materials.find(item => item.food === food);
        return {name:row.name, grams:row.grams - row.issued};
      }),
      addonMissing: step.addonMissing.map(food => {
        const row = materials.find(item => item.food === food);
        return {name:row.name, grams:row.addonHeld - row.addonIssued};
      }),
      prerequisite: step.waitingFor.map(stepTitle),
      coverage: (step.waitingCoverage??[]).map(stepTitle),
    })),
  };
}
