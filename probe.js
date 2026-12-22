const { performance } = require("node:perf_hooks");

const URL =
  "http://localhost:3000/opportunities?stageId=new_lead&page=1&limit=20";

const HEADERS = {
  "X-Workspace-Id": "000000000000000000000001"
};

const DURATION_SECONDS = 60;
const REQUESTS_PER_SECOND = 10;
const TOTAL_REQUESTS = DURATION_SECONDS * REQUESTS_PER_SECOND;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const latencies = [];
  const statusCodes = {};
  let errors = 0;
  const pending = [];

  console.log(`Starting benchmark: ${REQUESTS_PER_SECOND} req/sec`);
  console.log(`Duration: ${DURATION_SECONDS} seconds`);
  console.log(`Total requests: ${TOTAL_REQUESTS}`);

  const start = performance.now();

  for (let i = 0; i < TOTAL_REQUESTS; i++) {
    const scheduledTime = start + i * (1000 / REQUESTS_PER_SECOND);

    const request = (async () => {
      const requestStart = performance.now();

      try {
        const response = await fetch(URL, {
          headers: HEADERS,
          signal: AbortSignal.timeout(15000)
        });

        await response.arrayBuffer();

        const latency = performance.now() - requestStart;
        latencies.push(latency);

        statusCodes[response.status] =
          (statusCodes[response.status] || 0) + 1;

        if (!response.ok) errors++;
      } catch (error) {
        errors++;
      }
    })();

    pending.push(request);

    const remaining = scheduledTime + 1000 / REQUESTS_PER_SECOND
      - performance.now();

    if (remaining > 0) await sleep(remaining);
  }

  await Promise.all(pending);

  latencies.sort((a, b) => a - b);

  const percentile = p =>
    latencies.length
      ? Number(latencies[Math.ceil(p * latencies.length) - 1].toFixed(2))
      : null;

  const average = latencies.length
    ? latencies.reduce((sum, value) => sum + value, 0) / latencies.length
    : 0;

  console.log("\n--- BENCHMARK RESULTS ---");
  console.log("Scheduled requests:", TOTAL_REQUESTS);
  console.log("Completed responses:", latencies.length);
  console.log("Errors:", errors);
  console.log("HTTP status codes:", statusCodes);
  console.log("p50:", percentile(0.50), "ms");
  console.log("p95:", percentile(0.95), "ms");
  console.log("p99:", percentile(0.99), "ms");
  console.log("Average:", Number(average.toFixed(2)), "ms");
  console.log("Total elapsed:", Number(
    ((performance.now() - start) / 1000).toFixed(2)
  ), "seconds");
}

main().catch(console.error);
