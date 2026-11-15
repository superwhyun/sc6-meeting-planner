/** TEST DATA ONLY — 합성 Calling Notice 채움 데이터 (example.invalid, TEST 표기). */
export const CALLING_NOTICE_TEST_DATA = {
  "doc_header": "SC 6/WG 7 Nxxx",
  "committee_group": "JTC 1/SC 6/WG 7",
  "meeting_kind": "interim",
  "location_phrase": "in Testville, Exampleland",
  "meeting_dates": "7 – 10 June 2027",
  "source": "SC 6/WG 7 Convenor (Mx. Test CONVENOR)",
  "group_short": "SC 6/WG 7",
  "authority": "the Resolution 9.9.9 (TEST DATA) of JTC 1/SC 6 March 2027 meeting in Sampletown, Exampleland",
  "group": "WG 7",
  "meeting_month": "June 2027",
  "meeting_date_long": "7 (Monday) – 10 (Thursday) June 2027",
  "venue_name": "Example Conference Centre (TEST DATA)",
  "venue_address": "1 Example Street, Testville, Exampleland",
  "logistics_refs": [
    {
      "ref": "WG 7 Nxxx",
      "title": "Logistical information (TEST DATA)"
    }
  ],
  "topics": [
    {
      "text": "TEST project A;"
    },
    {
      "text": "TEST project B;"
    },
    {
      "text": "Other issues"
    }
  ],
  "attendance_mode": "either in person or remotely",
  "registration_deadline": "24 May 2027",
  "gd_note": " If you are not currently registered in GD as a WG 7 expert, you must register through your National Body.",
  "registration_url": "https://meetings.example.invalid/test-0001",
  "invitation_section": [
    {
      "group": "WG 7",
      "attendance_mode": "either in person or remotely",
      "annex_recipients": "the WG 7 convener and contact of meeting host"
    }
  ],
  "contacts": [
    {
      "name_line": "Mx. Test CONVENOR (SC 6/WG 7 Convenor)",
      "email": "convenor@example.invalid",
      "phone_line": ""
    },
    {
      "name_line": "Mx. Test HOST (Contact of meeting host)",
      "email": "host@example.invalid",
      "phone_line": "- Mobile: +00-0000-0000 (TEST)"
    }
  ],
  "contribution_recipients": "SC 6/WG 7 Convenor (convenor@example.invalid) and SC 6 Secretariat (secretariat@example.invalid)",
  "contributions_deadline": "24 May 2027",
  "remote_participation": [
    {
      "intro": "Zoom information for this WG 7 interim meeting is provided in the following web page.",
      "url": "https://meetings.example.invalid/test-0001",
      "note": "Experts who attend upon invitation from the Convener will receive separate Zoom access information."
    }
  ],
  "other_notes": [],
  "annex_a": [
    {
      "inviter": "convener"
    }
  ]
} as Record<string, unknown>
