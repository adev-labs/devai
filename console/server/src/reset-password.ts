// Replaces the Console password and ends every session; prints the new hash for the secrets file.
// The password is read from stdin so it stays out of shell history.
import { config } from "./config.js";
import { openDb } from "./db.js";
import { resetPassword } from "./features.js";
import { hashPassword } from "./password.js";

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", async () => {
  const password = input.replace(/\r?\n$/, "");
  if (password.length < 12) {
    console.error("The password must be at least 12 characters long");
    process.exit(1);
  }
  const hash = await hashPassword(password);
  const db = openDb(config.dataDir);
  resetPassword(db, hash);
  db.close();
  console.log(hash);
});
