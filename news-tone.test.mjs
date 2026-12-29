import test from "node:test";
import assert from "node:assert/strict";
import { newsTone } from "./news-tone.mjs";

test("only directional business evidence changes the tone", () => {
  assert.equal(newsTone("Net profit rises 20% and revenue grows 5%"), "Positive");
  assert.equal(newsTone("Company wins a ₹950 crore order"), "Positive");
  assert.equal(newsTone("Credit rating downgraded"), "Negative");
  assert.equal(newsTone("Board cuts annual guidance"), "Negative");
  assert.equal(newsTone("Net profit falls 9% while revenue rises 12%"), "Mixed");
  assert.equal(newsTone("Board publishes financial results"), "Neutral");
  assert.equal(newsTone("Earnings call scheduled on Tuesday"), "Neutral");
  assert.equal(newsTone("Stock jumps 5% on volume"), "Neutral");
  assert.equal(newsTone("Company denies rumours of a credit rating downgrade"), "Neutral");
});

