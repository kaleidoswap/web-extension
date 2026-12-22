// Keep the async crypto boundary narrow so both Vite and the non-splitting
// service-worker build can discard hash-wasm's unrelated hash implementations.
export { argon2id } from "hash-wasm";
