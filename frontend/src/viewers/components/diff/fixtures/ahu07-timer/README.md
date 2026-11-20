# AHU07 timer regression

`previous.xml` contains the exact `TIMER_Heartbeat` export from
[proj_1-studio5000 at ba2432d9d5f6671b0d09f81e36b59ac986fc6e27](https://github.com/nikteworks/proj_1-studio5000/blob/ba2432d9d5f6671b0d09f81e36b59ac986fc6e27/GRQ4A_EB_AHU07_CP.preview/RSLogix5000Content/Tags/TIMER_Heartbeat.xml).
The exported preset is 500. The fixture preserves its BOM and line endings.

The test creates a controlled current version by replacing Decorated `PRE=500`
with `PRE=200` and the matching L5K `[0,500,0]` with `[0,200,0]`.
The 200 version is a controlled fixture, not an independently verified historical export.
All other members and declaration attributes remain unchanged.

The expected semantic difference is `TIMER_Heartbeat.PRE`, type `DINT`, from 500
to 200. The primary Pretty table contains its Previous and Current rows without
an additional generic `data`, aggregate `value`, or representation tree.
The test also checks both captured originals against the fixture bytes.
