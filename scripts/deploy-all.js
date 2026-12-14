
import "dotenv/config";

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);

const API = "https://api.cloudflare.com/client/v4";
const ACCOUNTS_FILE = path.join(ROOT, "accounts.json");
const GENERATED_DIR = path.join(ROOT, ".generated");

const SOURCE_DIR = path.join(ROOT, "src");
const MIGRATIONS_DIR = path.join(ROOT, "migrations");

const COMPATIBILITY_DATE = "2026-12-14";

// ==================================================
// UTILITIES
// ==================================================

function fail(message) {
  throw new Error(message);
}

function log(message) {
  console.log(`[Cloudflare] ${message}`);
}

function checkFile(file) {
  if (!fs.existsSync(file)) {
    fail(`File tidak ditemukan: ${file}`);
  }
}

function run(command, args, env) {
  console.log(`\n$ ${command} ${args.join(" ")}`);

  const result = spawnSync(command, args, {
    cwd: ROOT,
    env,
    encoding: "utf8",
    stdio: "inherit",
    shell: false
  });

  if (result.error) {
    fail(result.error.message);
  }

  if (result.status !== 0) {
    fail(`Perintah gagal dengan exit code ${result.status}`);
  }
}

// ==================================================
// CLOUDFLARE API
// ==================================================

async function cfRequest(accountId, token, endpoint, options = {}) {
  const response = await fetch(`${API}${endpoint}`, {
    method: options.method || "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: options.body
      ? JSON.stringify(options.body)
      : undefined
  });

  let data;

  try {
    data = await response.json();
  } catch {
    fail(`Respons Cloudflare tidak valid: HTTP ${response.status}`);
  }

  if (!response.ok || !data.success) {
    const errors = (data.errors || [])
      .map(error => `${error.code}: ${error.message}`)
      .join(" | ");

    fail(
      `Cloudflare API gagal untuk akun ${accountId}: ${
        errors || `HTTP ${response.status}`
      }`
    );
  }

  return data.result;
}

// ==================================================
// VALIDASI AKUN DAN TOKEN
// ==================================================

async function validateAccount(account) {
  log(`Memeriksa ${account.name}`);

  const accountId = process.env[account.accountIdEnv]?.trim();
  const token = process.env[account.apiTokenEnv]?.trim();

  if (!accountId) {
    fail(`Secret ${account.accountIdEnv} belum diisi.`);
  }

  if (!token) {
    fail(`Secret ${account.apiTokenEnv} belum diisi.`);
  }

  if (!/^[a-f0-9]{32}$/i.test(accountId)) {
    fail(
      `Account ID ${account.name} tidak valid. ` +
      "Gunakan Account ID asli dari dashboard Cloudflare."
    );
  }

  // Periksa akses token ke akun
  await cfRequest(
    accountId,
    token,
    `/accounts/${accountId}`
  );

  log(`Autentikasi ${account.name} berhasil`);

  return {
    accountId,
    token
  };
}

// ==================================================
// CEK / BUAT D1 DATABASE
// ==================================================

async function ensureD1(accountId, token, databaseName) {
  log(`Memeriksa database ${databaseName}`);

  const databases = await cfRequest(
    accountId,
    token,
    `/accounts/${accountId}/d1/database?per_page=100`
  );

  const existing = databases.find(
    database => database.name === databaseName
  );

  if (existing) {
    log(`D1 sudah tersedia: ${databaseName}`);

    return existing.uuid;
  }

  log(`Membuat D1 baru: ${databaseName}`);

  const created = await cfRequest(
    accountId,
    token,
    `/accounts/${accountId}/d1/database`,
    {
      method: "POST",
      body: {
        name: databaseName
      }
    }
  );

  if (!created.uuid) {
    fail(`Database ${databaseName} berhasil dibuat tetapi UUID tidak ditemukan.`);
  }

  log(`D1 berhasil dibuat: ${databaseName}`);

  return created.uuid;
}

// ==================================================
// MEMBUAT KONFIGURASI WRANGLER
// ==================================================

function prepareProject(account, accountId, databaseId) {
  const projectDir = path.join(
    GENERATED_DIR,
    account.name
  );

  fs.rmSync(projectDir, {
    recursive: true,
    force: true
  });

  const srcDir = path.join(projectDir, "src");
  const migrationsDir = path.join(projectDir, "migrations");

  fs.mkdirSync(srcDir, { recursive: true });
  fs.mkdirSync(migrationsDir, { recursive: true });

  // Salin kode Worker
  fs.cpSync(SOURCE_DIR, srcDir, {
    recursive: true
  });

  // Salin SQL migration
  if (fs.existsSync(MIGRATIONS_DIR)) {
    fs.cpSync(MIGRATIONS_DIR, migrationsDir, {
      recursive: true
    });
  }

  const config = {
    name: account.workerName,
    main: "src/index.js",
    compatibility_date: COMPATIBILITY_DATE,

    account_id: accountId,

    d1_databases: [
      {
        binding: "DB",
        database_name: account.databaseName,
        database_id: databaseId,
        migrations_dir: "migrations"
      }
    ]
  };

  const configPath = path.join(
    projectDir,
    "wrangler.jsonc"
  );

  fs.writeFileSync(
    configPath,
    JSON.stringify(config, null, 2)
  );

  return configPath;
}

// ==================================================
// MIGRATION D1
// ==================================================

function applyMigrations(account, configPath, env) {
  log(`Menjalankan migration ${account.name}`);

  run(
    "npx",
    [
      "wrangler",
      "d1",
      "migrations",
      "apply",
      account.databaseName,
      "--remote",
      "--config",
      configPath
    ],
    env
  );

  log(`Migration selesai: ${account.name}`);
}

// ==================================================
// DEPLOY / UPDATE WORKER
// ==================================================

function deployWorker(account, configPath, env) {
  log(`Deploy Worker ${account.workerName}`);

  run(
    "npx",
    [
      "wrangler",
      "deploy",
      "--config",
      configPath
    ],
    env
  );

  log(`Worker berhasil di-deploy: ${account.name}`);
}

// ==================================================
// PROSES SATU AKUN
// ==================================================

async function deployAccount(account, index) {
  console.log("\n======================================");
  console.log(`AKUN ${index + 1}: ${account.name}`);
  console.log("======================================");

  const { accountId, token } =
    await validateAccount(account);

  const databaseId = await ensureD1(
    accountId,
    token,
    account.databaseName
  );

  const configPath = prepareProject(
    account,
    accountId,
    databaseId
  );

  const env = {
    ...process.env,
    CLOUDFLARE_ACCOUNT_ID: accountId,
    CLOUDFLARE_API_TOKEN: token
  };

  // Update struktur database
  applyMigrations(
    account,
    configPath,
    env
  );

  // Buat atau update Worker
  deployWorker(
    account,
    configPath,
    env
  );

  console.log(`\nBERHASIL: ${account.name}`);
}

// ==================================================
// PROSES SEMUA AKUN
// ==================================================

async function main() {
  console.log("======================================");
  console.log("CLOUDFLARE MULTI ACCOUNT MANAGER");
  console.log("DEPLOY / UPDATE ALL WORKERS");
  console.log("======================================");

  checkFile(ACCOUNTS_FILE);
  checkFile(path.join(SOURCE_DIR, "index.js"));

  const accounts = JSON.parse(
    fs.readFileSync(ACCOUNTS_FILE, "utf8")
  );

  if (!Array.isArray(accounts) || accounts.length === 0) {
    fail("accounts.json tidak berisi daftar akun.");
  }

  const names = new Set();

  for (const account of accounts) {
    const required = [
      "name",
      "accountIdEnv",
      "apiTokenEnv",
      "workerName",
      "databaseName"
    ];

    for (const field of required) {
      if (
        typeof account[field] !== "string" ||
        !account[field].trim()
      ) {
        fail(`Konfigurasi ${account.name || "akun"} tidak lengkap: ${field}`);
      }
    }

    if (names.has(account.name)) {
      fail(`Nama akun duplikat: ${account.name}`);
    }

    names.add(account.name);
  }

  fs.mkdirSync(GENERATED_DIR, {
    recursive: true
  });

  const successful = [];
  const failed = [];

  for (let i = 0; i < accounts.length; i++) {
    const account = accounts[i];

    try {
      await deployAccount(account, i);

      successful.push(account.name);
    } catch (error) {
      console.error(
        `\nGAGAL ${account.name}: ${error.message}`
      );

      failed.push({
        name: account.name,
        error: error.message
      });
    }
  }

  // ================================================
  // HASIL AKHIR
  // ================================================

  console.log("\n======================================");
  console.log("HASIL DEPLOYMENT");
  console.log("======================================");

  console.log(
    `Berhasil: ${successful.length}/${accounts.length}`
  );

  successful.forEach(name => {
    console.log(`OK: ${name}`);
  });

  console.log(
    `Gagal: ${failed.length}/${accounts.length}`
  );

  failed.forEach(item => {
    console.log(`ERROR: ${item.name} - ${item.error}`);
  });

  console.log("======================================");

  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

// ==================================================
// START
// ==================================================

main().catch(error => {
  console.error("\nFATAL ERROR:", error.message);
  process.exitCode = 1;
});
