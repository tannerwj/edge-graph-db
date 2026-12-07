import process from "node:process";
import { create, cleanup, seed, target } from "./staging.mjs";
import { small, large } from "./model.mjs";
const cmd = process.argv[2];
if (cmd === "create") await create();
else if (cmd === "small" || cmd === "large")
  console.log(JSON.stringify(await seed(target(), cmd === "small" ? small : large)));
else if (cmd === "cleanup") console.log(JSON.stringify(await cleanup(target())));
else throw Error("Use create, small, large or cleanup");
