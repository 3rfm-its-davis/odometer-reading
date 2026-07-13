import { handleDownload } from "~/utils/handleDownload";
import { requireAdminId } from "~/server/auth.server";

export async function loader({ request }: { request: Request }) {
  await requireAdminId(request);
  return null;
}

const downloadData = async (type: string) => {
  const res = await fetch(`/resources/download`, {
    method: "POST",
    body: new URLSearchParams({ downloadType: type }),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
  });
  if (!res.ok) {
    throw new Error("Failed to download data");
  }
  const data = await res.json();
  handleDownload(data, "json", type);
  console.log(`Downloaded ${type} data successfully`);
  return data;
};

const types = [
  "posts",
  "users",
  "admins",
  "incentiveTables",
  "invitations",
  "lastQualtricsResponseRetrievals",
  "messages",
  "participations",
  "postStatuses",
  "rejectionReasons",
  "userStatuses",
];

export default function Download() {
  return (
    <>
      <div className="p-4">
        <h1 className="text-2xl font-bold mb-4">Download Data</h1>
        <div>
          <button
            onClick={() => {
              types.forEach((type, index) => {
                setTimeout(() => {
                  downloadData(type);
                }, index * 1000);
              });
            }}
            className="bg-green-500 hover:bg-green-700 text-white font-bold py-2 px-4 rounded mb-4"
          >
            Download All
          </button>
        </div>
        {types.map((type) => (
          <button
            key={type}
            onClick={() => downloadData(type)}
            className="bg-blue-500 hover:bg-blue-700 text-white font-bold py-2 px-4 rounded mr-2 mb-2"
          >
            Download {type.charAt(0).toUpperCase() + type.slice(1)}
          </button>
        ))}
      </div>
    </>
  );
}
