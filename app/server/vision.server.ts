import ImageAnalysisClient from "@azure-rest/ai-vision-image-analysis";
import { AzureKeyCredential } from "@azure/core-auth";

const endpoint = process.env.VISION_ENDPOINT!;
const key = process.env.VISION_KEY!;

export const analyzeImage = async (buffer: Buffer): Promise<number> => {
  if (!endpoint || !key) {
    throw new Error("Azure Vision endpoint and key must be set in .env file");
  }

  const credential = new AzureKeyCredential(key);
  const client = ImageAnalysisClient(endpoint, credential);

  const features = ["Caption", "Read"];

  console.log("buffer size:", buffer.length);

  const result = await client.path("/imageanalysis:analyze").post({
    body: buffer,
    queryParameters: {
      features: features,
    },
    contentType: "application/octet-stream",
  });

  const iaResult = result.body;

  let odometerLines: string[] = [];

  if ("readResult" in iaResult && iaResult.readResult) {
    iaResult.readResult.blocks.forEach((block) => {
      block.lines.forEach((line) => {
        odometerLines.push(line.text);
      });
    });
  }

  console.log("Odometer lines:", odometerLines);

  const numbers = odometerLines
    .map((line) => line.replace(/[^\d\s\.]/g, "").trim())
    .map((line) => line.replace(/^\.+|\.+$/g, ""))
    .filter((line) => line.length > 0);

  console.log("Extracted numbers:", numbers);

  const unsegmented4to6DigitNumbers = numbers
    .filter(
      (num) =>
        !isNaN(parseFloat(num)) &&
        parseFloat(num) > 1000 &&
        parseFloat(num) < 2000000
    )
    .map((num) => parseFloat(num))
    .filter(
      (line) =>
        !(
          line >= 100000 &&
          line < 2000000 &&
          parseFloat(line.toString().slice(0, 3)) % 20 === 0 &&
          parseFloat(line.toString().slice(-3)) % 20 === 0
        )
    )
    .filter(
      (line) =>
        !(
          line >= 10000 &&
          line < 100000 &&
          parseFloat(line.toString().slice(0, 2)) % 20 === 0 &&
          parseFloat(line.toString().slice(-3)) % 20 === 0
        )
    )
    .sort((a, b) => b - a);

  if (unsegmented4to6DigitNumbers.length > 0) {
    return unsegmented4to6DigitNumbers[0];
  }

  const segmentedAndConcatenatedNumbers = numbers.reduce((acc, line) => {
    if (line.match(/\s/)) {
      const numbers = line
        .split(/\s+/)
        .filter((num) => !isNaN(parseFloat(num)));
      if (
        numbers.length === 2 &&
        numbers.every((num) => parseFloat(num) % 20 === 0)
      ) {
        return acc;
      } else {
        return [...acc, ...line.split(/\s+/), line.replace(/\s+/g, "")];
      }
    } else {
      return [...acc, line];
    }
  }, [] as string[]);

  console.log(
    "Segmented and concatenated numbers:",
    segmentedAndConcatenatedNumbers
  );

  const zeroFilledNumbers = segmentedAndConcatenatedNumbers.filter(
    (num) => num.length >= 4 && num.startsWith("0")
  );

  if (zeroFilledNumbers.length > 0) {
    return zeroFilledNumbers
      .map((num) => parseFloat(num))
      .sort((a, b) => b - a)[0];
  }

  const odometerLinesFiltered = segmentedAndConcatenatedNumbers
    .filter((line) => line.length > 0)
    .map((line) => parseFloat(line))
    .filter((line) => !isNaN(line))
    .filter((line) => line > 1000 && line < 2000000)
    .sort((a, b) => b - a);

  if (odometerLinesFiltered.length > 0) {
    return odometerLinesFiltered[0];
  }

  console.log("No valid odometer reading found in the image.");
  return 0;
};
