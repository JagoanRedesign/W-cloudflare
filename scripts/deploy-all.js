import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const accountsPath = path.join(root, "accounts.json");
const generatedRoot = path.join(root, ".generated");
const apiBase = "https://api.cloudflare.com/client/v4";
const compatibilityDate = "2026-12-14";

function fail(message) {
  throw new Error(message);
}

function run(command, args, env) {
  console.log(`\n$ ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, {
    cwd: root,
    env,
    stdio: "inherit",
    shell: process.platform === "win32"
  });
  if (result.status !== 0) {
    fail(`Perintah gagal (exit ${result.status}): ${command}`);
  }
}

async function cfRequest(accountId, token, endpoint, options = {}) {
  const response = await fetch(`${apiBase}${endpoint}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });

  let body;
  try {
    body = await response.json();
  } catch {
    fail(`Cloudflare API mengembalikan respons bukan JSON (${response.status}).`);
  }

  if (!response.ok || !body.success) {
    const details = (body.errors || [])
      .map(e => `${e.code}: ${e.message}`)
      .join("; ");
    fail(`Cloudflare API gagal untuk akun ${accountId}: ${details || response.status}`);
  }
  return body.result;
}

async function ensureD1(accountId, token, databaseName) {
  const list = await cfRequest(
    accountId, token,
    `/accounts/${accountId}/d1/database?per_page=100`
  );

  const existing = Array.isArray(list)
    ? list.find(db => db.name === databaseName)
    : null;

  if (existing) {
    console.log(`D1 sudah ada: ${databaseName} (${existing.uuid})`);
    return existing.uuid;
  }

  const created = await cfRequest(
    accountId, token,
    `/accounts/${accountId}/d1/database`,
    {
      method: "POST",
      body: JSON.stringify({ name: databaseName })
    }
  );

  console.log(`D1 dibuat: ${databaseName} (${created.uuid})`);
  return created.uuid;
}

function writeAccountProject(account, accountId, databaseId) {
  const dir = path.join(generatedRoot, account.name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "migrations"), { recursive: true });

  fs.copyFileSync(
    path.join(root, "src", "index.js"),
    path.join(dir, "src", "index.js")
  );
  const migrationsSource = path.join(root, "migrations");
  for (const file of fs.readdirSync(migrationsSource)) {
    if (file.endsWith(".sql")) {
      fs.copyFileSync(
        path.join(migrationsSource, file),
        path.join(dir, "migrations", file)
      );
    }
  }

  const config = {
    "$schema": "node_modules/wrangler/config-schema.json",
    name: account.workerName,
    main: "src/index.js",
    compatibility_date: compatibilityDate,
    account_id: accountId,
    d1_databases: [{
      binding: "DB",
      database_name: account.databaseName,
      database_id: databaseId,
      migrations_dir: "migrations"
    }]
  };

  const configPath = path.join(dir, "wrangler.jsonc");
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n");
  return configPath;
}

async function deployAccount(account, index) {
  console.log(`\n========== ${account.name} (${index + 1}) ==========`);

  const accountId = process.env[account.accountIdEnv];
  const token = process.env[account.apiTokenEnv];

  if (!accountId || !token) {
    fail(`Variabel ${account.accountIdEnv} atau ${account.apiTokenEnv} belum diisi.`);
  }

  const databaseId = await ensureD1(
    accountId,
    token,
    account.databaseName
  );

  const configPath = writeAccountProject(account, accountId, databaseId);
  const env = {
    ...process.env,
    CLOUDFLARE_ACCOUNT_ID: accountId,
    CLOUDFLARE_API_TOKEN: token
  };

  run("npx", [
    "wrangler", "d1", "migrations", "apply",
    account.databaseName,
    "--remote",
    "--config", configPath
  ], env);

  run("npx", [
    "wrangler", "deploy",
    "--config", configPath
  ], env);

  console.log(`Selesai: ${account.name}`);
}

async function main() {
  if (!fs.existsSync(accountsPath)) {
    fail("accounts.json belum ada. Salin accounts.example.json menjadi accounts.json.");
  }

  const accounts = JSON.parse(fs.readFileSync(accountsPath, "utf8"));
  if (!Array.isArray(accounts) || accounts.length === 0) {
    fail("accounts.json harus berupa array yang berisi minimal satu akun.");
  }

  const names = new Set();
  for (const account of accounts) {
    for (const key of ["name", "accountIdEnv", "apiTokenEnv", "workerName", "databaseName"]) {
      if (!account[key]) fail(`Konfigurasi akun tidak lengkap: field ${key} wajib diisi.`);
    }
    if (names.has(account.name)) fail(`Nama akun duplikat: ${account.name}`);
    names.add(account.name);
  }

  fs.mkdirSync(generatedRoot, { recursive: true });

  let success = 0;
  const failures = [];

  for (let i = 0; i < accounts.length; i++) {
    try {
      await deployAccount(accounts[i], i);
      success++;
    } catch (error) {
      console.error(`GAGAL ${accounts[i].name}: ${error.message}`);
      failures.push({ name: accounts[i].name, message: error.message });
    }
  }

  console.log("\n========== RINGKASAN ==========");
  console.log(`Berhasil: ${success}/${accounts.length}`);
  console.log(`Gagal: ${failures.length}/${accounts.length}`);
  for (const item of failures) console.log(`- ${item.name}: ${item.message}`);

  if (failures.length) process.exitCode = 1;
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
