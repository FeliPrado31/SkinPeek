// Calculates the DORA metrics (https://dora.dev/guides/dora-metrics) from the production deployments registered in GitHub.
// A deployment is a fix if one of its commits starts with "hotfix:" or "Revert", and then the one before it counts as failed.
// Usage: GITHUB_REPOSITORY=owner/repo GITHUB_TOKEN=... node scripts/dora.js [days]
import {pathToFileURL} from "node:url";

const HOUR = 60 * 60 * 1000;

const median = (values) => {
    if(!values.length) return null;
    const sorted = values.toSorted((a, b) => a - b), middle = sorted.length >> 1;
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const isFix = (deployment) => deployment.commits.some(commit => /^(hotfix\b|revert\b)/i.test(commit.message));

// deployments: [{date, commits: [{date, message}]}], successful ones only, oldest first. Dates are timestamps
export const calculateMetrics = (deployments, days) => {
    const fixes = deployments.filter(isFix);
    // several fixes in a row are the same failure, which ends with the last one
    const recoveries = [];
    let failedAt = null;
    deployments.forEach((deployment, i) => {
        if(!isFix(deployment)) return;
        failedAt ??= deployments[i - 1]?.date ?? null;
        const next = deployments[i + 1];
        if(failedAt !== null && !(next && isFix(next))) {
            recoveries.push(deployment.date - failedAt);
            failedAt = null;
        }
    });
    const failed = deployments.filter((_, i) => deployments[i + 1] && isFix(deployments[i + 1]));

    return {
        deployments: deployments.length,
        deploymentsPerWeek: deployments.length / days * 7,
        leadTimeHours: toHours(median(deployments.flatMap(d => d.commits.map(commit => d.date - commit.date)))),
        failRate: deployments.length ? failed.length / deployments.length : null,
        recoveryHours: toHours(median(recoveries)),
        reworkRate: deployments.length ? fixes.length / deployments.length : null
    };
}

const toHours = (ms) => ms === null ? null : ms / HOUR;

const api = async (path) => {
    const resp = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/${path}`, {
        headers: {Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json"}
    });
    if(!resp.ok) throw new Error(`GitHub answered ${resp.status} to ${path}`);
    return await resp.json();
}

const fetchDeployments = async (since) => {
    const successful = [];
    let previous = null; // the last one before the period, to know which commits the first one brought
    for(let page = 1; !previous; page++) {
        const deployments = await api(`deployments?per_page=100&page=${page}`); // newest first
        for(const {id, sha, environment} of deployments) {
            if(!/^production/i.test(environment)) continue;
            const success = (await api(`deployments/${id}/statuses?per_page=100`)).findLast(status => status.state === "success");
            if(!success) continue;

            const deployment = {sha, date: Date.parse(success.created_at)};
            if(deployment.date < since) { previous = deployment; break; }
            successful.unshift(deployment);
        }
        if(deployments.length < 100) break;
    }

    for(const deployment of successful) {
        const commits = previous
            ? (await api(`compare/${previous.sha}...${deployment.sha}?per_page=100`)).commits
            : [await api(`commits/${deployment.sha}`)];
        deployment.commits = commits.map(({commit}) => ({date: Date.parse(commit.committer.date), message: commit.message}));
        previous = deployment;
    }
    return successful;
}

const formatReport = (metrics, days) => {
    const hours = (value) => value === null ? "sin datos" : `${value.toFixed(1)} h`;
    const percent = (value) => value === null ? "sin datos" : `${Math.round(value * 100)} %`;
    return [
        `## Métricas DORA, últimos ${days} días`, "",
        "| Métrica | Valor |", "|---|---|",
        `| Despliegues | ${metrics.deployments} (${metrics.deploymentsPerWeek.toFixed(1)} por semana) |`,
        `| Tiempo del commit en master a producción (mediana) | ${hours(metrics.leadTimeHours)} |`,
        `| Despliegues que fallaron | ${percent(metrics.failRate)} |`,
        `| Tiempo para recuperarse de un fallo (mediana) | ${hours(metrics.recoveryHours)} |`,
        `| Despliegues hechos para arreglar algo | ${percent(metrics.reworkRate)} |`, ""
    ].join("\n");
}

if(process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const days = Number(process.argv[2]) || 30;
    console.log(formatReport(calculateMetrics(await fetchDeployments(Date.now() - days * 24 * HOUR), days), days));
}
