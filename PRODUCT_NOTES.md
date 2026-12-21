# Product choices and research notes

## What the first version is designed to solve

GradKit is aimed at graduate and engineering students who repeatedly switch between small tasks: running code, preparing assignment files, resizing photos for forms, editing notes, and checking academic numbers.

The following current public student-tool pages surfaced recurring task categories:

- Golash's student tools highlight attendance, CGPA conversion, PDF-to-mock-test workflows, resumes, and deadline tracking: https://golash.in/tools/
- LeelaRam's student kit highlights SGPA/CGPA, attendance, photo/signature resizing, and a PDF maker for photos-to-PDF and merging: https://www.leelaramtechnologies.com/upfront/colleges
- StudyToolkit groups attendance/CGPA, resume tools, PDF merge/split/conversion, OCR, image resizing and study planning: https://www.studytoolkit.live/
- LazyStudents groups PDF, notes, code/data and student productivity tasks such as resume building, merging PDFs, attendance tracking and JSON formatting: https://www.lazystudents.in/

A search for publicly indexed X/Twitter posts did not surface reliable, attributable student-post results in this research pass. These notes therefore do not claim to be a survey of Twitter users or quantify demand. The feature selection is based on the public student-tool task categories above, then narrowed to tools that can reasonably run in a static browser app.

## Deliberate first-release scope

Included now: a browser-based JavaScript/HTML/Python playground, optional Judge0 connection for C++/Java, PDF merge/extract/text/images, image resize/format conversion, text/DOCX editing, attendance/SGPA/CGPA/percentage calculators, JSON/Base64/URL/text utilities, and a local workspace with optional Supabase sync.

Good candidates for a later release: OCR for scanned notes, a resume builder, assignment/deadline planner, timetable and study-hour tracker, citation formatter, CSV/spreadsheet preview, and a stronger cloud file workspace. These should be added one at a time after real student testing rather than shipping many untested buttons.
