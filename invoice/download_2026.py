import os
import base64
from datetime import datetime
from tqdm import tqdm

from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import InstalledAppFlow
from googleapiclient.discovery import build

SCOPES = ["https://www.googleapis.com/auth/gmail.readonly"]

QUERY = (
    '(from:receipt1@mongini.in OR from:receipt2@mongini.in OR from:receipt3@mongini.in OR from:receipt4@mongini.in OR from:receipt5@mongini.in) '
    'after:2026/08/01 '
    'before:2026/08/25'
)

YEAR = "2026"

os.makedirs(os.path.join("downloads", "Invoices", YEAR), exist_ok=True)
os.makedirs(os.path.join("downloads", "ROSReceipts", YEAR), exist_ok=True)
os.makedirs(os.path.join("downloads", "CRDR", YEAR), exist_ok=True)

def get_service():
    creds = None

    if os.path.exists("token.json"):
        creds = Credentials.from_authorized_user_file(
            "token.json",
            SCOPES,
        )

    if not creds or not creds.valid:

        if creds and creds.expired and creds.refresh_token:
            creds.refresh(Request())

        else:
            flow = InstalledAppFlow.from_client_secrets_file(
                "credentials.json",
                SCOPES,
            )
            creds = flow.run_local_server(port=0)

        with open("token.json", "w") as token:
            token.write(creds.to_json())

    return build("gmail", "v1", credentials=creds)


service = get_service()

print("Searching Gmail for 2026 (01/08 - 24/08)...")

messages = []

request = service.users().messages().list(
    userId="me",
    q=QUERY,
    maxResults=500,
)

while request:
    response = request.execute()

    messages.extend(response.get("messages", []))

    request = service.users().messages().list_next(
        request,
        response,
    )

print(f"Found {len(messages)} emails\n")


downloaded = 0
skipped = 0


def save_attachment(part, message_id, subject, email_date):

    global downloaded
    global skipped

    filename = part.get("filename", "")

    if filename == "":
        return

    if not filename.lower().endswith(".pdf"):
        return

    attachment_id = part["body"].get("attachmentId")

    if not attachment_id:
        return

    # Decide folder based on subject
    if "INVOICE-EMAIL" in subject or "INVOICE NO" in subject:
        folder = os.path.join("downloads", "Invoices", YEAR)

    elif "ROSRECEIPT-EMAIL" in subject or "RECEIPT NO" in subject:
        folder = os.path.join("downloads", "ROSReceipts", YEAR)

    elif "CRDR-EMAIL" in subject or "CREDIT NOTE" in subject:
        folder = os.path.join("downloads", "CRDR", YEAR)

    else:
        return

    # Rename file with email date
    if email_date:
        date_str = email_date.strftime("%Y%m%d")
        name, ext = os.path.splitext(filename)
        filename = f"{date_str}_{name}{ext}"

    filepath = os.path.join(folder, filename)

    if os.path.exists(filepath):
        print(f"SKIPPED (already exists): {filename}")
        skipped += 1
        return

    attachment = (
        service.users()
        .messages()
        .attachments()
        .get(
            userId="me",
            messageId=message_id,
            id=attachment_id,
        )
        .execute()
    )

    data = base64.urlsafe_b64decode(attachment["data"])

    with open(filepath, "wb") as f:
        f.write(data)

    downloaded += 1

def traverse(parts, message_id, subject, email_date):

    for part in parts:

        if "parts" in part:
            traverse(part["parts"], message_id, subject, email_date)

        save_attachment(part, message_id, subject, email_date)

for msg in tqdm(messages):

    message = (
        service.users()
        .messages()
        .get(
            userId="me",
            id=msg["id"],
            format="full",
        )
        .execute()
    )

    headers = message["payload"].get("headers", [])

    subject = ""
    date_str = ""

    for h in headers:

        if h["name"].lower() == "subject":
            subject = h["value"]
        
        if h["name"].lower() == "date":
            date_str = h["value"]

    subject = subject.upper()
    
    # Parse email date
    email_date = None
    if date_str:
        try:
            # Gmail date format: e.g., "Tue, 15 Aug 2023 10:30:45 +0000"
            email_date = datetime.strptime(date_str, "%a, %d %b %Y %H:%M:%S %z")
        except:
            pass

    if (
        "INVOICE-EMAIL" not in subject
        and "INVOICE NO" not in subject
        and "ROSRECEIPT-EMAIL" not in subject
        and "RECEIPT NO" not in subject
        and "CRDR-EMAIL" not in subject
        and "CREDIT NOTE" not in subject
    ):
        print(f"SKIPPED (subject filter): {subject}")
        continue

    payload = message["payload"]

    if "parts" in payload:
        traverse(payload["parts"], msg["id"], subject, email_date)

    else:
        save_attachment(payload, msg["id"], subject, email_date)


print("\n==========================")
print("Download Complete - 2026 (01/08 - 24/08)")
print("==========================")
print("Downloaded :", downloaded)
print("Skipped    :", skipped)
print("Saved To:")
print(os.path.abspath("downloads"))
