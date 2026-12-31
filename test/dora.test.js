import {test} from "node:test";
import assert from "node:assert/strict";
import {calculateMetrics} from "../scripts/dora.js";

const HOUR = 60 * 60 * 1000;
const deployment = (hour, message, writtenAt = hour - 2) => ({date: hour * HOUR, commits: [{date: writtenAt * HOUR, message}]});

test("a fix marks the deployment before it as failed", () => {
    const metrics = calculateMetrics([deployment(10, "Add A"), deployment(20, "Add B"), deployment(23, "hotfix: B crashed"), deployment(40, "Add C", 36)], 14);
    assert.deepEqual(metrics, {deployments: 4, deploymentsPerWeek: 2, leadTimeHours: 2, failRate: 0.25, recoveryHours: 3, reworkRate: 0.25});
});

test("several fixes in a row are one recovery", () => {
    const metrics = calculateMetrics([deployment(10, "Add A"), deployment(11, "hotfix: A"), deployment(15, 'Revert "Add A"')], 7);
    assert.equal(metrics.recoveryHours, 5);
});

test("works before the first deployment", () => {
    assert.deepEqual(calculateMetrics([], 30), {deployments: 0, deploymentsPerWeek: 0, leadTimeHours: null, failRate: null, recoveryHours: null, reworkRate: null});
});
