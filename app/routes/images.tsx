import { LoaderFunctionArgs } from "@remix-run/node";
import { useFetcher, useLoaderData } from "@remix-run/react";
import { useRef, useState } from "react";
import { requireAdminId } from "~/server/auth.server";
import { prisma } from "~/server/prisma.server";

export async function loader({ request }: LoaderFunctionArgs) {
  await requireAdminId(request);
  const posts = await prisma.post.findMany({
    select: {
      id: true,
      createdAt: true,
      image: true,
      reading: true,
      postStatusId: true,
      postedById: true,
      notes: true,
    },
    where: {
      postStatusId: {
        equals: "approved",
      },
    },
    orderBy: [
      {
        postedById: "asc",
      },
      {
        createdAt: "asc",
      },
    ],
  });

  return posts;
}

const handleOCR = async (image: string) => {
  console.log("handleOCR", image);
  const res = await fetch("/resources/ocr", {
    method: "POST",
    body: new URLSearchParams({ url: image }),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
  });

  if (!res.ok) {
    console.error("Failed to fetch OCR result:", res.statusText);
    return null;
  } else {
    const data = await res.json();
    console.log("OCR result fetched successfully", data);
    return data;
  }
};

export default function Images() {
  const data = useLoaderData<typeof loader>().map((item) => {
    return {
      Id: item.id,
      Image_Create_Date: item.createdAt,
      Image: item.image,
      VMT: item.reading,
      Notes: item.notes,
    };
  });
  const updateFetcher = useFetcher<boolean>();
  const [currentIndex, setCurrentIndex] = useState<number | null>(null);
  const stopRef = useRef(false);
  const [isShowingIncorrectOnly, setIsShowingIncorrectOnly] = useState(false);

  const OCRAccuracy =
    (
      (data.filter(
        (item) =>
          item.VMT > 0 &&
          Math.abs(
            item.VMT - Number(item.Notes?.match(/Odometer: (\d+)/)?.[1])
          ) < 1
      ).length /
        data.length) *
      100
    ).toFixed(2) + "%";

  const waitUntil = (condition: () => boolean) =>
    new Promise<void>((resolve) => {
      const interval = setInterval(() => {
        if (condition()) {
          clearInterval(interval);
          resolve();
        }
      }, 100);
    });

  const ocrAll = async () => {
    stopRef.current = false;
    setCurrentIndex(0);
    for (let i = 0; i < data.length; i++) {
      if (stopRef.current) {
        console.log("OCR process stopped by user");
        break;
      }
      setCurrentIndex(i);
      console.log("Processing image", i + 1, "of", data.length);
      const result = await handleOCR(data[i].Image);

      console.log("OCR result for", data[i].Image, result);
      if (result) {
        const newNote = `Odometer: ${result}\nDone at: ${new Date().toLocaleString()}`;
        const formData = new FormData();
        formData.append("id", data[i].Id);
        formData.append("notes", newNote);
        updateFetcher.submit(formData, {
          method: "post",
          action: "/resources/update-note",
        });
        await waitUntil(() => updateFetcher.state === "idle");
        console.log("OCR and update done for", data[i].Image);
        console.log("Waiting for 3 seconds before next OCR");
      }
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    setCurrentIndex(null);
    console.log("OCR process completed");
  };

  const stopOCR = () => {
    stopRef.current = true;
    setCurrentIndex(null);
  };

  return (
    <>
      <h1 className="text-xl font-bold mb-4">OCR Results: {OCRAccuracy}</h1>

      <button
        className="bg-green-500 text-white px-4 py-2 rounded mb-4"
        onClick={() => ocrAll()}
      >
        OCR All
      </button>

      {currentIndex !== null && (
        <>
          <button
            className="bg-red-500 text-white px-4 py-2 rounded mb-4 ml-4"
            onClick={() => stopOCR()}
          >
            Stop OCR
          </button>
          <p className="mb-4">
            Processing image {currentIndex + 1} of {data.length}
          </p>
        </>
      )}

      <button
        className="bg-blue-500 text-white px-4 py-2 rounded mb-4"
        onClick={() => setIsShowingIncorrectOnly(!isShowingIncorrectOnly)}
      >
        {isShowingIncorrectOnly ? "Show All Images" : "Show Incorrect Only"}
      </button>

      <div className="grid grid-cols-6 gap-4">
        {data
          .filter(
            (item) =>
              !isShowingIncorrectOnly ||
              item.VMT !== Number(item.Notes?.match(/Odometer: (\d+)/)?.[1])
          )
          .map((item, index) => (
            <Image
              key={item.Id}
              item={item}
              isHighlighted={index === currentIndex}
            />
          ))}
      </div>
    </>
  );
}

const Image: React.FC<{
  item: {
    Id: string;
    Image_Create_Date: string;
    Image: string;
    VMT: number;
    Notes: string | null;
  };
  isHighlighted?: boolean;
}> = (props) => {
  const { item } = props;
  const updateFetcher = useFetcher<boolean>();
  const [ocrResult, setOcrResult] = useState<number | null>(null);

  const ocr = async () => {
    const result = await handleOCR(item.Image);
    if (result !== undefined) {
      console.log("OCR result for", item.Image, result);
      setOcrResult(result);
    }
  };

  return (
    <div
      className={props.isHighlighted ? "border border-blue-500" : "border"}
    >
      <img
        src={item.Image}
        alt={`Image ${item.Id}`}
        className="w-full h-auto"
      />
      <button
        onClick={() => ocr()}
        className="bg-blue-700 text-white px-4 py-2 rounded"
      >
        OCR
      </button>
      <p>{item.VMT}</p>
      <p className="whitespace-pre-line">{item.Notes}</p>
      {ocrResult && (
        <div className="flex justify-between items-center">
          <p>{ocrResult}</p>
          <button
            className="bg-green-700 text-white px-4 py-2 rounded"
            onClick={() => {
              const newNote = `OCR Odometer: ${ocrResult}\nOCR done at: ${new Date().toLocaleString()}`;
              const formData = new FormData();
              formData.append("id", item.Id);
              formData.append("notes", newNote);
              updateFetcher.submit(formData, {
                method: "post",
                encType: "application/x-www-form-urlencoded",
                action: "/resources/update-note",
              });
            }}
          >
            Confirm
          </button>
        </div>
      )}
    </div>
  );
};
