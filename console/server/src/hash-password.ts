// Prints a hash for CONSOLE_PASSWORD_HASH. The password is read from stdin so it stays out of shell history.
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
  console.log(await hashPassword(password));
});
