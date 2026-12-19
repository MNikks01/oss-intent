// k6 run -e BASE_URL=http://localhost:3000 -e API_KEY=osi_... apps/api/load/k6.js   (after load/seed.sql, on a scratch database)
// Raise RATE_LIMIT_PER_MINUTE first: every request comes from one address.
// A go-to-market team reading its company list, opening companies, and now and then the weekly report.
import http from "k6/http";
import { check, sleep } from "k6";

const BASE = __ENV.BASE_URL || "http://localhost:3000";
const tagged = (name) => ({ headers: { authorization: `Bearer ${__ENV.API_KEY}` }, tags: { name } });

export const options = {
  scenarios: {
    team: {
      executor: "ramping-vus",
      exec: "team",
      stages: [
        { duration: "10s", target: 20 },
        { duration: "30s", target: 20 },
        { duration: "5s", target: 0 },
      ],
    },
    reports: { executor: "constant-arrival-rate", exec: "report", rate: 2, timeUnit: "1s", duration: "40s", preAllocatedVUs: 5 },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{name:list}": ["p(95)<500"],
    "http_req_duration{name:account}": ["p(95)<200"],
    "http_req_duration{name:report}": ["p(95)<500"],
    checks: ["rate>0.99"],
  },
};

const page = () => http.get(`${BASE}/v1/accounts?limit=20&offset=${Math.floor(Math.random() * 100) * 20}`, tagged("list"));

export function setup() {
  return { ids: Array.from({ length: 10 }, () => page().json("accounts.#.id")).flat() };
}

export function team({ ids }) {
  check(page(), { "list 200": (r) => r.status === 200 && r.json("accounts.#") === 20 });
  for (let i = 0; i < 3; i++) {
    const id = ids[Math.floor(Math.random() * ids.length)];
    check(http.get(`${BASE}/v1/accounts/${id}`, tagged("account")), { "account 200": (r) => r.status === 200 });
  }
  sleep(1);
}

export function report() {
  check(http.get(`${BASE}/v1/reports/weekly`, tagged("report")), { "report 200": (r) => r.status === 200 });
}
