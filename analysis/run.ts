import { AnalysisError, runAtomic } from "./pipeline";

function argument(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new AnalysisError(`${name} requires a value`);
  }
  return value;
}

try {
  const inputDirectory = argument("--input-dir", "test");
  const outputDirectory = argument("--output-dir", "analysis/out");
  runAtomic(inputDirectory, outputDirectory);
  console.log(`analysis outputs written to ${outputDirectory}`);
} catch (error) {
  if (error instanceof AnalysisError) {
    console.error(`analysis failed: ${error.message}`);
    process.exitCode = 1;
  } else {
    throw error;
  }
}
