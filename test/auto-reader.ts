import AnthropicFoundry from "@anthropic-ai/foundry-sdk";
import dotenv from "dotenv";
import fs from "fs/promises";
import path from "path";

dotenv.config();

const endpoint = process.env.AZURE_EXISTING_AIPROJECT_ENDPOINT!;
const deploymentName = "claude-opus-4-5";
const apiKey = process.env.AZURE_EXISTING_AIPROJECT_KEY!;

const client = new AnthropicFoundry({
  baseURL: endpoint,
  apiKey: apiKey,
});

async function readOdometerFromImage(imagePath: string) {
  const imageBase64 = await fs
    .readFile(imagePath)
    .then((data) => data.toString("base64"));

  const result = await client.messages.create({
    model: deploymentName,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text:
              "You are an expert at reading car odometer values from dashboard photos.\n\n" +
              "Please extract only the primary odometer value (total accumulated mileage). " +
              "Ignore trip meters, fuel range, oil life, temperature, RPM, etc." +
              "Sometimes the odometer display is small or blurry so be careful not to overlook a decimal point or confound similar numbers such as 0 and 8.\n\n" +
              "Return ONLY valid JSON:\n" +
              '{ "odometer_estimated": <number or null>, "unit": "km" | "mi" | null, "confidence": <0.0 - 1.0> }\n\n' +
              "If the image is blurry, try to infer the best estimated number.\n" +
              'If you are still unable to decipher, return { "odometer_estimated": null, "unit": null, "confidence": null }.',
          },
          {
            type: "image",
            source: {
              type: "base64",
              media_type: "image/jpeg",
              data: imageBase64,
            },
          },
        ],
      },
    ],
    max_tokens: 150,
  });

  try {
    const parsed = JSON.parse(
      (result.content[0] as any).text?.replace("```json", "").replace("```", "")
    );
    return parsed as {
      odometer_estimated: number | null;
      unit: "km" | "mi" | null;
      confidence: number | null;
    };
  } catch (e) {
    console.error("Failed to parse response:", result);
    throw e;
  }
}

type ReadingResult = {
  id: string;
  odometer_estimated: number | null;
  odometer_actual: number | null;
  post_status: string | null;
  unit: "km" | "mi" | null;
  confidence: number | null;
};

async function main() {
  let currentResults: ReadingResult[] = [];

  try {
    currentResults = JSON.parse(
      await fs.readFile(
        `./test/odometer-readings-${deploymentName}.json`,
        "utf-8"
      )
    );
  } catch (e) {
    console.log("No existing results file, starting fresh.");
  }

  const processedPostIds = new Set(
    currentResults.map((r: ReadingResult) => r.id)
  );
  const posts = JSON.parse(
    await fs.readFile("./test/posts_7_28_2025.json", "utf-8")
  ).filter((post: any) => !processedPostIds.has(post.id));

  const imageDir = "./test/actual_images";

  const imageFiles = await fs.readdir(imageDir);

  for (const post of posts) {
    const imageFilePath = imageFiles.find((f) => f.includes(post.id));

    if (!imageFilePath) {
      currentResults.push({
        id: post.id,
        odometer_estimated: null,
        odometer_actual: post.reading || null,
        post_status: post.postStatusId || null,
        unit: null,
        confidence: null,
      });
      continue;
    }

    const fullPath = path.join(imageDir, imageFilePath);
    console.log("Processing:", fullPath);

    try {
      const result = await readOdometerFromImage(fullPath);
      currentResults.push({
        id: post.id,
        odometer_estimated: result.odometer_estimated,
        odometer_actual: post.reading || null,
        post_status: post.postStatusId || null,
        unit: result.unit,
        confidence: result.confidence,
      });
    } catch (e) {
      console.error("Error processing file:", fullPath, e);
    }

    await fs.writeFile(
      `./test/odometer-readings-${deploymentName}.json`,
      JSON.stringify(currentResults, null, 2)
    );
  }

  const results = currentResults.sort((a, b) => {
    const [aId, aSeq] = a.id.split("-IMG-").map((x) => parseInt(x, 10));
    const [bId, bSeq] = b.id.split("-IMG-").map((x) => parseInt(x, 10));
    if (aId !== bId) {
      return aId - bId;
    }
    return aSeq - bSeq;
  });

  // // check if the image's estimated odometer is the same to that of the previous image's estimated odometer
  // // if so, change the post status to "duplicate-odometer"
  // for (let i = 1; i < results.length; i++) {
  //   const current = results[i];
  //   const previous = results[i - 1];
  //   if (
  //     current.odometer_estimated !== null &&
  //     current.odometer_estimated === previous.odometer_estimated
  //   ) {
  //     current.post_status = "duplicate-odometer";
  //   }
  // }

  await fs.writeFile(
    `./test/odometer-readings-${deploymentName}.json`,
    JSON.stringify(results, null, 2)
  );

  const validResults = results.filter(
    (r) => r.post_status === "approved" || r.post_status === "rejected"
  );

  const correctResults = validResults.filter(
    (r) => r.odometer_estimated === r.odometer_actual
  );

  console.log(
    "accuracy:",
    correctResults.length,
    " / ",
    validResults.length,
    "=",
    correctResults.length / validResults.length
  );

  console.log("images with wrong reading:");
  for (const r of validResults) {
    if (r.odometer_estimated !== r.odometer_actual) {
      console.log(
        `Post ID: ${r.id}, Estimated: ${r.odometer_estimated}, Actual: ${r.odometer_actual}, Unit: ${r.unit}, Confidence: ${r.confidence}`
      );
    }
  }

  console.log(
    `Odometer readings written to ./test/odometer-readings-${deploymentName}.json`
  );
}

main().catch((err) => {
  console.error("Fatal error:", err);
});
